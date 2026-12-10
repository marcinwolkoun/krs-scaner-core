-- =====================================================================
-- KRS Scaner :: 1000 :: widoki i funkcje RPC (wołane z Lovable przez
-- supabase.rpc(...)) oraz funkcje obliczeniowe wołane przez worker.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Domknięcie hierarchii PKD (przodek -> potomek, łącznie z samym sobą).
-- Pozwala liczyć agregaty dla działu '62' z kodów podklas '62.01.Z'.
-- ---------------------------------------------------------------------
create table public.pkd_closure (
  ancestor_id   integer not null references public.pkd_code(id) on delete cascade,
  descendant_id integer not null references public.pkd_code(id) on delete cascade,
  depth         smallint not null,
  primary key (ancestor_id, descendant_id)
);
create index pkd_closure_desc on public.pkd_closure (descendant_id);

create or replace function public.refresh_pkd_closure()
returns void language sql security definer set search_path = public, extensions as $$
  truncate public.pkd_closure;
  insert into public.pkd_closure (ancestor_id, descendant_id, depth)
  with recursive t(ancestor_id, descendant_id, depth) as (
    select id, id, 0 from public.pkd_code
    union all
    select t.ancestor_id, c.id, t.depth + 1
    from t join public.pkd_code c on c.parent_id = t.descendant_id
  )
  select ancestor_id, descendant_id, depth from t;
$$;

-- ---------------------------------------------------------------------
-- Dane finansowe do wykresów / porównywarki: tylko obowiązujące
-- sprawozdania jednostkowe.
-- ---------------------------------------------------------------------
create view public.v_entity_financials with (security_invoker = true) as
select s.entity_id, s.fiscal_year, s.months, fs.period_start, fs.period_end, fs.schema_family, fs.pl_variant,
       s.revenue, s.operating_profit as ebit, s.ebitda, s.ebitda_method, s.net_profit,
       s.total_assets, s.equity, s.total_liabilities, s.financial_debt, s.net_debt, s.cash, s.cfo, s.capex,
       r.ros, r.operating_margin, r.ebitda_margin, r.roa, r.roe, r.current_ratio, r.quick_ratio,
       r.debt_ratio, r.net_debt_to_ebitda, r.revenue_growth, r.net_profit_growth
from public.financial_statement fs
join public.fs_summary s       on s.statement_id = fs.id
left join public.financial_ratio r on r.statement_id = fs.id
where fs.is_effective and not fs.is_consolidated;

-- Krawędzie grafu w postaci (posiadacz -> spółka).
create view public.v_graph_edge with (security_invoker = true) as
select r.id, r.role, r.function_title, r.ownership_pct, r.valid_from, r.valid_to, r.is_current, r.source,
       case when r.holder_person_id is not null then 'p' else 'e' end as holder_kind,
       coalesce(r.holder_person_id, r.holder_entity_id) as holder_id,
       r.target_entity_id
from public.relationship r;

-- ---------------------------------------------------------------------
-- Graf powiązań: sąsiedztwo spółki do max_depth "skoków" (spółka->osoba = 1).
-- "1. stopień" w UI (spółka -> osoby -> inne spółki) to max_depth = 2,
-- "2. stopień" to max_depth = 4. Filtry: role, minimalny % udziałów
-- (dotyczy krawędzi udziałowych i BO), tylko stan aktualny.
-- Zwraca jsonb { nodes: [...], edges: [...] } gotowe dla Cytoscape.js.
-- ---------------------------------------------------------------------
create or replace function public.graph_neighborhood(
  root_entity        uuid,
  max_depth          integer default 2,
  roles              public.relation_role[] default null,
  min_ownership_pct  numeric default null,
  only_current       boolean default true,
  max_nodes          integer default 400
) returns jsonb
language sql stable security invoker set search_path = public, extensions as $$
with recursive
edges as (
  select * from public.v_graph_edge e
  where (not only_current or e.is_current)
    and (roles is null or e.role = any(roles))
    and (min_ownership_pct is null
         or e.role not in ('shareholder','beneficial_owner')
         or e.ownership_pct >= min_ownership_pct)
),
walk(kind, id, depth) as (
  select 'e'::text, root_entity, 0
  union
  select n.kind, n.id, w.depth + 1
  from walk w
  cross join lateral (
    -- od spółki do jej posiadaczy (osoby / spółki-matki)
    select e.holder_kind as kind, e.holder_id as id
    from edges e where w.kind = 'e' and e.target_entity_id = w.id
    union all
    -- od posiadacza (osoby lub spółki) do spółek, w których ma rolę
    select 'e', e.target_entity_id
    from edges e where e.holder_kind = w.kind and e.holder_id = w.id
  ) n
  where w.depth < least(max_depth, 6)
),
nodes as (
  select kind, id, min(depth) as depth
  from walk group by kind, id
  order by min(depth), id
  limit max_nodes
),
node_json as (
  select jsonb_build_object(
           'id', n.kind || ':' || n.id, 'kind', n.kind, 'depth', n.depth,
           'label', coalesce(en.name, p.first_name || ' ' || p.last_name),
           'krs', en.krs, 'status', en.status, 'revenue', en.latest_revenue) as j
  from nodes n
  left join public.entity en on n.kind = 'e' and en.id = n.id
  left join public.person p  on n.kind = 'p' and p.id  = n.id
),
edge_json as (
  select jsonb_build_object(
           'id', e.id, 'source', e.holder_kind || ':' || e.holder_id, 'target', 'e:' || e.target_entity_id,
           'role', e.role, 'title', e.function_title, 'pct', e.ownership_pct,
           'from', e.valid_from, 'to', e.valid_to) as j
  from edges e
  where exists (select 1 from nodes n where n.kind = e.holder_kind and n.id = e.holder_id)
    and exists (select 1 from nodes n where n.kind = 'e' and n.id = e.target_entity_id)
)
select jsonb_build_object(
  'nodes', coalesce((select jsonb_agg(j) from node_json), '[]'::jsonb),
  'edges', coalesce((select jsonb_agg(j) from edge_json), '[]'::jsonb),
  'truncated', (select count(*) from nodes) >= max_nodes);
$$;

-- ---------------------------------------------------------------------
-- Wyszukiwarka: NIP / KRS / REGON (dokładnie), nazwa (także historyczna,
-- trigramy, bez polskich znaków), osoba (zarząd, wspólnicy, BO).
-- ---------------------------------------------------------------------
create or replace function public.search_all(q text, max_results integer default 20)
returns table (kind text, id uuid, label text, sublabel text, score real)
language sql stable security invoker set search_path = public, extensions as $$
  with norm as (
    select public.normalize_text(q) as nq, regexp_replace(q, '[^0-9]', '', 'g') as digits
  ),
  by_id as (
    select 'entity'::text, e.id, e.name, coalesce('KRS ' || e.krs, 'NIP ' || e.nip), 1.0::real
    from public.entity e, norm
    where length(norm.digits) in (9, 10, 14)
      and norm.digits in (e.krs, e.nip, e.regon)
  ),
  by_name as (
    select 'entity'::text, e.id, e.name, coalesce('KRS ' || e.krs, 'NIP ' || e.nip),
           greatest(similarity(e.name_norm, norm.nq),
                    coalesce((select max(similarity(h.name_norm, norm.nq))
                              from public.entity_name_history h where h.entity_id = e.id), 0))::real
    from public.entity e, norm
    where e.name_norm % norm.nq
       or exists (select 1 from public.entity_name_history h where h.entity_id = e.id and h.name_norm % norm.nq)
  ),
  by_person as (
    select 'person'::text, p.id, p.first_name || ' ' || p.last_name,
           (select string_agg(distinct e.name, ', ')
              from public.relationship r join public.entity e on e.id = r.target_entity_id
             where r.holder_person_id = p.id and r.valid_to is null),
           similarity(p.full_name_norm, norm.nq)::real * 0.95
    from public.person p, norm
    where p.full_name_norm % norm.nq
  )
  select * from (
    select * from by_id union all select * from by_name union all select * from by_person
  ) x
  order by 5 desc
  limit max_results;
$$;

-- ---------------------------------------------------------------------
-- Ranking TOP spółek w kodzie PKD (dowolny poziom hierarchii).
-- ---------------------------------------------------------------------
create or replace function public.pkd_ranking(
  p_pkd_id      integer,
  p_year        smallint,
  p_region      varchar(2) default null,   -- kod TERYT województwa
  p_min_revenue numeric default null,
  p_max_revenue numeric default null,
  p_order_by    text default 'revenue',    -- 'revenue' | 'net_profit' | 'ebitda_margin' | 'revenue_growth'
  p_limit       integer default 50,
  p_offset      integer default 0
) returns table (
  entity_id uuid, name text, krs char(10), voivodeship text,
  revenue numeric, net_profit numeric, ebitda numeric, ebitda_margin numeric, ros numeric, revenue_growth numeric,
  rank bigint
)
language sql stable security invoker set search_path = public, extensions as $$
  select e.id, e.name, e.krs, e.voivodeship,
         f.revenue, f.net_profit, f.ebitda, f.ebitda_margin, f.ros, f.revenue_growth,
         row_number() over (order by
           case p_order_by when 'net_profit'     then f.net_profit
                           when 'ebitda_margin'  then f.ebitda_margin
                           when 'revenue_growth' then f.revenue_growth
                           else f.revenue end desc nulls last)
  from public.pkd_closure c
  join public.entity_pkd ep on ep.pkd_id = c.descendant_id and ep.is_primary and ep.valid_to is null
  join public.entity e on e.id = ep.entity_id
  join public.v_entity_financials f on f.entity_id = e.id and f.fiscal_year = p_year
  where c.ancestor_id = p_pkd_id
    and (p_region is null or e.teryt_voiv = p_region)
    and (p_min_revenue is null or f.revenue >= p_min_revenue)
    and (p_max_revenue is null or f.revenue <= p_max_revenue)
  order by 11
  limit p_limit offset p_offset;
$$;

-- ---------------------------------------------------------------------
-- Przeliczenie agregatów PKD za rok (wołane przez worker po imporcie).
-- Każdy podmiot liczony raz na każdym poziomie hierarchii (wg PKD przeważającego).
-- ---------------------------------------------------------------------
create or replace function public.compute_pkd_aggregates(p_year smallint)
returns integer language plpgsql security definer set search_path = public, extensions as $$
declare
  v_rows integer;
  v_eoy  date := make_date(p_year, 12, 31);
begin
  delete from public.pkd_aggregate where fiscal_year = p_year;

  insert into public.pkd_aggregate (
    pkd_id, fiscal_year, region, size_class, entities_active, entities_reporting,
    revenue_sum, net_profit_sum, ebitda_sum, total_assets_sum, revenue_yoy_lfl,
    net_margin_q1, net_margin_q2, net_margin_q3, ebitda_margin_q1, ebitda_margin_q2, ebitda_margin_q3,
    roe_q2, revenue_q2)
  with base as (
    select distinct on (c.ancestor_id, e.id)
           c.ancestor_id as pkd_id, e.id as entity_id, coalesce(e.teryt_voiv, '00') as voiv,
           f.revenue, f.net_profit, f.ebitda, f.total_assets, f.ros, f.ebitda_margin, f.roe,
           prev.revenue as prev_revenue,
           coalesce(public.size_class_of(f.revenue), 'micro') as sc
    from public.entity e
    join public.entity_pkd ep on ep.entity_id = e.id and ep.is_primary
                             and (ep.valid_from is null or ep.valid_from <= v_eoy)
                             and (ep.valid_to   is null or ep.valid_to   >  v_eoy)
    join public.pkd_closure c on c.descendant_id = ep.pkd_id
    left join public.v_entity_financials f    on f.entity_id = e.id and f.fiscal_year = p_year
    left join public.v_entity_financials prev on prev.entity_id = e.id and prev.fiscal_year = p_year - 1
    where (e.registered_at   is null or e.registered_at   <= v_eoy)
      and (e.deregistered_at is null or e.deregistered_at >  v_eoy)
    order by c.ancestor_id, e.id, (ep.source = 'krs') desc
  )
  select pkd_id, p_year,
         case when grouping(voiv) = 1 then 'PL' else voiv end,
         case when grouping(sc)   = 1 then 'all' else sc end,
         count(*),
         count(revenue),
         sum(revenue), sum(net_profit), sum(ebitda), sum(total_assets),
         sum(revenue) filter (where prev_revenue is not null)
           / nullif(sum(prev_revenue) filter (where revenue is not null), 0) - 1,
         percentile_cont(0.25) within group (order by ros),
         percentile_cont(0.50) within group (order by ros),
         percentile_cont(0.75) within group (order by ros),
         percentile_cont(0.25) within group (order by ebitda_margin),
         percentile_cont(0.50) within group (order by ebitda_margin),
         percentile_cont(0.75) within group (order by ebitda_margin),
         percentile_cont(0.50) within group (order by roe),
         percentile_cont(0.50) within group (order by revenue)
  from base
  group by grouping sets ((pkd_id), (pkd_id, voiv), (pkd_id, sc));
  get diagnostics v_rows = row_count;

  -- dynamika r/r i CAGR na podstawie wcześniej policzonych lat
  update public.pkd_aggregate a set
    revenue_yoy     = a.revenue_sum / nullif(p1.revenue_sum, 0) - 1,
    revenue_cagr_3y = case when p3.revenue_sum > 0 and a.revenue_sum > 0
                           then power(a.revenue_sum / p3.revenue_sum, 1.0 / 3) - 1 end,
    revenue_cagr_5y = case when p5.revenue_sum > 0 and a.revenue_sum > 0
                           then power(a.revenue_sum / p5.revenue_sum, 1.0 / 5) - 1 end
  from public.pkd_aggregate a0
  left join public.pkd_aggregate p1 on (p1.pkd_id, p1.region, p1.size_class, p1.fiscal_year) = (a0.pkd_id, a0.region, a0.size_class, p_year - 1)
  left join public.pkd_aggregate p3 on (p3.pkd_id, p3.region, p3.size_class, p3.fiscal_year) = (a0.pkd_id, a0.region, a0.size_class, p_year - 3)
  left join public.pkd_aggregate p5 on (p5.pkd_id, p5.region, p5.size_class, p5.fiscal_year) = (a0.pkd_id, a0.region, a0.size_class, p_year - 5)
  where a.fiscal_year = p_year and a0.fiscal_year = p_year
    and (a.pkd_id, a.region, a.size_class) = (a0.pkd_id, a0.region, a0.size_class);

  return v_rows;
end $$;

-- updated_at
create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
create trigger entity_touch       before update on public.entity       for each row execute function public.touch_updated_at();
create trigger person_touch       before update on public.person       for each row execute function public.touch_updated_at();
create trigger relationship_touch before update on public.relationship for each row execute function public.touch_updated_at();
create trigger valuation_touch    before update on public.valuation    for each row execute function public.touch_updated_at();
