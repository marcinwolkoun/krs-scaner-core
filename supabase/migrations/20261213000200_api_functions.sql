-- =====================================================================
-- KRS Scaner :: 1213-0200 :: Funkcje API dla stron portalu (RPC)
-- Wszystkie działają z prawami wywołującego (security invoker), więc RLS
-- i przełącznik widoczności osób obowiązują tak samo jak przy zwykłych zapytaniach.
-- Zwracają JSON gotowy do renderowania po stronie serwera (SSR w Lovable).
-- =====================================================================

-- Karta spółki: wszystko w jednym zapytaniu (SSR + SEO).
create or replace function public.company_profile(p_krs text)
returns jsonb language sql stable security invoker set search_path = public, extensions as $$
  with e as (select * from public.entity where krs = lpad(p_krs, 10, '0'))
  select case when not exists (select 1 from e) then null else jsonb_build_object(
    'entity', (select to_jsonb(e) - 'name_norm' from e),
    'seo', (select jsonb_build_object('path', s.path, 'slug', s.slug, 'indexable', s.indexable, 'lastmod', s.lastmod)
            from public.v_entity_seo s join e on e.id = s.id),
    'pkd', coalesce((select jsonb_agg(jsonb_build_object('code', c.code, 'version', c.version, 'name', c.name,
                                                         'primary', ep.is_primary, 'source', ep.source)
                                      order by ep.is_primary desc, c.code)
                     from public.entity_pkd ep join public.pkd_code c on c.id = ep.pkd_id join e on e.id = ep.entity_id
                     where ep.valid_to is null), '[]'::jsonb),
    'people', coalesce((select jsonb_agg(jsonb_build_object(
                          'role', r.role, 'title', r.function_title, 'from', r.valid_from, 'to', r.valid_to,
                          'pct', r.ownership_pct, 'shares_value', r.shares_value,
                          'person', case when p.id is not null then jsonb_build_object('id', p.id,
                                      'name', p.first_name || coalesce(' ' || p.second_names, '') || ' ' || p.last_name) end,
                          'entity', case when h.id is not null then jsonb_build_object('id', h.id, 'name', h.name, 'krs', h.krs, 'country', h.country) end)
                        order by r.valid_to nulls first, r.role, r.ownership_pct desc nulls last)
                       from public.relationship r join e on e.id = r.target_entity_id
                       left join public.person p on p.id = r.holder_person_id
                       left join public.entity h on h.id = r.holder_entity_id
                       where r.holder_entity_id is not null or p.id is not null), '[]'::jsonb),
    'holdings', coalesce((select jsonb_agg(jsonb_build_object('krs', t.krs, 'name', t.name, 'role', r.role, 'pct', r.ownership_pct))
                          from public.relationship r join e on e.id = r.holder_entity_id
                          join public.entity t on t.id = r.target_entity_id where r.valid_to is null), '[]'::jsonb),
    'financials', coalesce((select jsonb_agg(to_jsonb(f) - 'entity_id' order by f.fiscal_year)
                            from public.v_entity_financials f join e on e.id = f.entity_id), '[]'::jsonb),
    'vat', (select jsonb_build_object('status', v.status, 'checked_at', v.checked_at, 'registration_date', v.registration_date,
                                      'removal_date', v.removal_date, 'request_id', v.mf_request_id)
            from public.vat_check v join e on e.id = v.entity_id order by v.checked_at desc limit 1),
    'bank_accounts', (select count(*) from public.bank_account b join e on e.id = b.entity_id),
    'risk_flags', coalesce((select jsonb_agg(jsonb_build_object('flag', f.flag, 'severity', f.severity, 'since', f.raised_at, 'details', f.details)
                                             order by f.severity desc, f.raised_at desc)
                            from public.risk_flag f join e on e.id = f.entity_id where f.cleared_at is null), '[]'::jsonb),
    'insolvency', coalesce((select jsonb_agg(to_jsonb(i) - 'entity_id' order by i.opened_at desc)
                            from public.insolvency_proceeding i join e on e.id = i.entity_id), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(x order by x->>'at' desc) from (
                          select jsonb_build_object('at', ev.occurred_at, 'kind', ev.kind, 'title', ev.title) x
                          from public.entity_event ev join e on e.id = ev.entity_id
                          order by ev.occurred_at desc limit 30) q), '[]'::jsonb)
  ) end;
$$;

-- Profil osoby: funkcje i udziały w spółkach, także historyczne.
create or replace function public.person_profile(p_person uuid)
returns jsonb language sql stable security invoker set search_path = public, extensions as $$
  select jsonb_build_object(
    'person', jsonb_build_object('id', p.id, 'first_name', p.first_name, 'second_names', p.second_names,
                                 'last_name', p.last_name, 'citizenship', p.citizenship),
    'roles', coalesce((select jsonb_agg(jsonb_build_object(
                  'krs', t.krs, 'name', t.name, 'status', t.status, 'city', t.city, 'role', r.role, 'title', r.function_title,
                  'pct', r.ownership_pct, 'from', r.valid_from, 'to', r.valid_to, 'revenue', t.latest_revenue)
                order by r.valid_to nulls first, t.latest_revenue desc nulls last)
               from public.relationship r join public.entity t on t.id = r.target_entity_id
               where r.holder_person_id = p.id), '[]'::jsonb),
    'companies_current', (select count(distinct r.target_entity_id) from public.relationship r
                          where r.holder_person_id = p.id and r.valid_to is null))
  from public.person p where p.id = p_person;
$$;

-- Porównanie z konkurencją: spółki z tej samej podklasy PKD o najbliższych przychodach
-- w danym roku, z pozycją spółki względem kwartyli branży.
create or replace function public.peer_comparison(p_entity uuid, p_year smallint default null, p_limit integer default 10)
returns jsonb language sql stable security invoker set search_path = public, extensions as $$
  with me as (
    select e.id, e.primary_pkd_id,
           coalesce(p_year, (select max(f.fiscal_year) from public.v_entity_financials f where f.entity_id = e.id)) as yr
    from public.entity e where e.id = p_entity
  ),
  base as (select f.* from public.v_entity_financials f join me on f.entity_id = me.id and f.fiscal_year = me.yr),
  peers as (
    select f.*, e.name, e.krs, e.city
    from public.v_entity_financials f
    join public.entity e on e.id = f.entity_id
    join me on e.primary_pkd_id = me.primary_pkd_id and f.fiscal_year = me.yr and e.id <> me.id
    where f.revenue is not null
    order by abs(ln(greatest(f.revenue, 1)) - ln(greatest((select revenue from base), 1)))
    limit p_limit
  )
  select jsonb_build_object(
    'year', (select yr from me),
    'pkd', (select jsonb_build_object('code', c.code, 'name', c.name) from public.pkd_code c join me on c.id = me.primary_pkd_id),
    'company', (select to_jsonb(b) - 'entity_id' from base b),
    'peers', coalesce((select jsonb_agg(jsonb_build_object('krs', krs, 'name', name, 'city', city, 'revenue', revenue,
                         'ebitda_margin', ebitda_margin, 'ros', ros, 'roe', roe, 'revenue_growth', revenue_growth,
                         'debt_ratio', debt_ratio, 'net_debt_to_ebitda', net_debt_to_ebitda) order by revenue desc) from peers), '[]'::jsonb),
    'sector', (select jsonb_build_object('entities_reporting', a.entities_reporting,
                 'net_margin', jsonb_build_array(a.net_margin_q1, a.net_margin_q2, a.net_margin_q3),
                 'ebitda_margin', jsonb_build_array(a.ebitda_margin_q1, a.ebitda_margin_q2, a.ebitda_margin_q3),
                 'roe_median', a.roe_q2, 'revenue_median', a.revenue_q2, 'revenue_yoy', a.revenue_yoy, 'revenue_yoy_lfl', a.revenue_yoy_lfl)
               from public.pkd_aggregate a join me on a.pkd_id = me.primary_pkd_id and a.fiscal_year = me.yr
               where a.region = 'PL' and a.size_class = 'all')
  );
$$;

-- Dane wejściowe do wyceny (silnik DCF i mnożników działa w przeglądarce):
-- ostatni rok i historia, mnożniki branżowe, propozycje założeń.
create or replace function public.valuation_inputs(p_entity uuid)
returns jsonb language sql stable security invoker set search_path = public, extensions as $$
  with hist as (
    select s.* from public.fs_summary s join public.financial_statement fs on fs.id = s.statement_id
    where s.entity_id = p_entity and fs.is_effective and not s.is_consolidated
  ),
  last as (select * from hist order by fiscal_year desc limit 1),
  first3 as (select * from hist where fiscal_year = (select fiscal_year - 3 from last))
  select jsonb_build_object(
    'base_year', (select fiscal_year from last),
    'last', (select jsonb_build_object('revenue', revenue, 'ebitda', ebitda, 'ebit', operating_profit, 'net_profit', net_profit,
               'depreciation', depreciation, 'capex', capex, 'net_debt', net_debt, 'cash', cash, 'equity', equity,
               'financial_debt', financial_debt, 'income_tax', income_tax, 'gross_profit', gross_profit,
               'working_capital', coalesce(inventories, 0) + coalesce(st_receivables, 0) - coalesce(st_liabilities, 0)) from last),
    'history', coalesce((select jsonb_agg(jsonb_build_object('year', fiscal_year, 'revenue', revenue, 'ebitda', ebitda,
                           'ebit', operating_profit, 'net_profit', net_profit, 'capex', capex, 'depreciation', depreciation) order by fiscal_year)
                         from hist), '[]'::jsonb),
    'revenue_cagr_3y', (select case when f.revenue > 0 and l.revenue > 0 then power(l.revenue / f.revenue, 1.0 / 3) - 1 end
                        from last l, first3 f),
    'effective_tax_rate', (select case when gross_profit > 0 and income_tax >= 0 then least(income_tax / gross_profit, 0.5) end from last),
    'sector_multiples', (select jsonb_build_object('ev_ebitda', m.ev_ebitda, 'ev_sales', m.ev_sales, 'pe', m.pe,
                           'as_of', m.as_of_date, 'source', m.source, 'sample_size', m.sample_size,
                           'illiquidity_discount', m.illiquidity_discount_default)
                         from public.sector_multiple m
                         join public.pkd_closure pc on pc.ancestor_id = m.pkd_id
                         join public.entity e on e.primary_pkd_id = pc.descendant_id and e.id = p_entity
                         order by pc.depth, m.as_of_date desc limit 1),
    'defaults', jsonb_build_object('tax_rate', 0.19, 'tax_rate_small', 0.09, 'terminal_growth', 0.025,
                                   'risk_free', 0.055, 'equity_risk_premium', 0.065, 'size_premium', 0.03, 'forecast_years', 5)
  );
$$;

-- Kanał zmian (strona główna, alerty): ostatnie zdarzenia w spółkach.
create or replace function public.recent_changes(p_limit integer default 50, p_kinds text[] default null, p_pkd text default null)
returns table (occurred_at timestamptz, kind text, title text, krs char(10), name text, city text, path text)
language sql stable security invoker set search_path = public, extensions as $$
  select ev.occurred_at, ev.kind::text, ev.title, e.krs, e.name, e.city, s.path
  from public.entity_event ev
  join public.entity e on e.id = ev.entity_id
  left join public.v_entity_seo s on s.id = e.id
  where (p_kinds is null or ev.kind::text = any(p_kinds))
    and (p_pkd is null or e.primary_pkd_id in (select pc.descendant_id from public.pkd_closure pc
                                                join public.pkd_code c on c.id = pc.ancestor_id where c.code = p_pkd))
  order by ev.occurred_at desc
  limit least(p_limit, 200);
$$;

grant execute on function public.company_profile(text), public.person_profile(uuid),
  public.peer_comparison(uuid, smallint, integer), public.valuation_inputs(uuid),
  public.recent_changes(integer, text[], text) to anon, authenticated;
