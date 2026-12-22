-- =====================================================================
-- KRS Scaner :: dane dla strony zapytaniami na żądanie zamiast całej migawki
--
-- Migawka z 20261215000100_web_snapshot.sql przy ~50 tys. spółek ma 18 MB
-- JSON-a; Worker Cloudflare (plan Free, 128 MB pamięci) po sparsowaniu
-- potrzebował ~170–440 MB i ~0,7–0,9 s CPU, więc strony zwracały 500/503.
--
-- Teraz:
--   * public.web_meta() zwraca MAŁE dane wspólne (v = 2, ~2 MB przy
--     50 tys. spółek): słowniki PKD, liczniki spółek wg kodu PKD i miast,
--     najnowsze wpisy KRS, powiązania spółka–spółka z krótkim opisem
--     powiązanych spółek (grupy kapitałowe, droga między spółkami).
--     Gotowy JSON leży w etl.web_meta_cache; refresh_web_snapshot() (wołane
--     po każdym przebiegu ETL) przebudowuje go przez refresh_web_meta().
--     Starą migawkę usuwa 20261222000200_drop_web_snapshot.sql.
--   * pozostałe dane strona pobiera na żądanie, tylko dla spółek, które
--     pokazuje: web_companies, web_search, web_list, web_relations,
--     web_sitemap_companies. Wiersz spółki ma ten sam zwarty format co
--     wcześniej (tablica, KRS zamiast UUID).
-- Funkcje są SECURITY DEFINER i same stosują regułę widoczności osób
-- (person_visibility), jak web_snapshot_build.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Przeważający kod PKD 2007 spółki: oznaczony jako przeważający, a gdy
-- żaden nie jest oznaczony – najniższy kod (tak samo liczy strona).
-- ---------------------------------------------------------------------
create or replace function public.web_primary_pkd()
returns table (entity_id uuid, code text, section text)
language sql stable security definer set search_path = public as $$
  select distinct on (ep.entity_id) ep.entity_id, p.code, p.section
  from entity_pkd ep
  join pkd_code p on p.id = ep.pkd_id and p.version = '2007'
  where ep.valid_to is null
  order by ep.entity_id, ep.is_primary desc, p.code
$$;
revoke execute on function public.web_primary_pkd() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Wąska tabela pomocnicza do list i filtrów (region, branża, rankingi).
-- Odświeżana razem z web_meta (refresh_web_meta). Pełne dane spółki
-- zawsze idą z public.entity przez web_company_rows.
-- ---------------------------------------------------------------------
create table if not exists etl.web_entity (
  id            uuid primary key,
  krs           char(10) not null,
  name_norm     text,
  primary_code  text,
  section       text,
  woj           text,
  city          text,
  city_norm     text,
  status        text,
  has_fin       boolean not null default false,
  revenue       numeric,
  capital       numeric,
  registered_at date
);
create index if not exists web_entity_woj_city on etl.web_entity (woj, city);
create index if not exists web_entity_code on etl.web_entity (primary_code text_pattern_ops);

create or replace function public.refresh_web_entity()
returns integer
language plpgsql volatile security definer set search_path = public as $$
declare n integer;
begin
  -- delete + insert zamiast truncate: czytający stronę nie czekają na blokadę
  delete from etl.web_entity;
  insert into etl.web_entity
  select e.id, e.krs, e.name_norm, pr.code, pr.section, lower(e.voivodeship), upper(e.city),
         public.normalize_text(e.city), e.status::text,
         exists (select 1 from financial_statement fs where fs.entity_id = e.id and fs.is_effective and not fs.is_consolidated),
         e.latest_revenue, e.share_capital, e.registered_at
  from entity e
  left join public.web_primary_pkd() pr on pr.entity_id = e.id
  where e.krs is not null;
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke execute on function public.refresh_web_entity() from public, anon, authenticated;
grant execute on function public.refresh_web_entity() to etl_worker, service_role;

-- ---------------------------------------------------------------------
-- Wiersze spółek w zwartym formacie (kolejność pól jak w web_snapshot v1):
-- [krs, nip, regon, name, slug, legal_form, status, registered_at, share_capital,
--  street, building_no, unit_no, postal_code, city, municipality, county, voivodeship,
--  pkd2007 "kod*,kod", pkd2025, vat[], banks, flags[], events[], last_entry_date, fin[]]
-- ---------------------------------------------------------------------
create or replace function public.web_company_rows(ids uuid[])
returns json
language sql stable security definer set search_path = public as $$
with
ent as (
  select e.id, e.krs, e.nip, e.regon, e.name, e.slug, e.legal_form, e.status,
         e.registered_at, e.share_capital, e.street, e.building_no, e.unit_no,
         e.postal_code, e.city, e.municipality, e.county, e.voivodeship
  from entity e
  where e.id = any(ids) and e.krs is not null
),
pk as (
  select ep.entity_id,
         string_agg(case when p.version = '2007' then p.code || case when ep.is_primary then '*' else '' end end, ',') as c2007,
         string_agg(case when p.version = '2025' then p.code || case when ep.is_primary then '*' else '' end end, ',') as c2025
  from entity_pkd ep
  join pkd_code p on p.id = ep.pkd_id
  where ep.valid_to is null and ep.entity_id = any(ids)
  group by ep.entity_id
),
vat as (
  select distinct on (entity_id) entity_id, status, as_of_date, registration_date, removal_date
  from vat_check where entity_id = any(ids)
  order by entity_id, as_of_date desc
),
banks as (
  select entity_id, count(*)::int as n from bank_account where entity_id = any(ids) group by entity_id
),
flags as (
  select entity_id, json_agg(json_build_array(flag, severity, raised_at, details)) as f
  from risk_flag where cleared_at is null and entity_id = any(ids) group by entity_id
),
evs as (
  select entity_id, json_agg(json_build_array(occurred_at, kind, title) order by occurred_at desc) as ev
  from (
    select entity_id, occurred_at, kind, title,
           row_number() over (partition by entity_id order by occurred_at desc) as rn
    from entity_event where entity_id = any(ids)
  ) x where rn <= 50 group by entity_id
),
last_entry as (
  select entity_id, max(entry_date) as d from krs_entry where entity_id = any(ids) group by entity_id
),
fin as (
  select fs.entity_id,
         json_agg(json_build_array(
           s.fiscal_year,
           s.revenue, s.operating_profit, s.ebitda, s.net_profit, s.total_assets, s.fixed_assets,
           s.current_assets, s.inventories, s.st_receivables, s.cash, s.equity, s.provisions,
           s.lt_liabilities, s.st_liabilities, s.total_liabilities, s.financial_debt, s.cfo, s.cfi,
           s.cff, s.capex, s.depreciation,
           r.ros, r.operating_margin, r.ebitda_margin, r.roa, r.roe, r.current_ratio, r.quick_ratio,
           r.cash_ratio, r.debt_ratio, r.equity_ratio, r.net_debt_to_ebitda, r.interest_coverage,
           r.revenue_growth, r.net_profit_growth, r.ebitda_growth
         ) order by s.fiscal_year) as f
  from financial_statement fs
  join fs_summary s on s.statement_id = fs.id and s.is_consolidated = false
  left join financial_ratio r on r.statement_id = fs.id
  where fs.is_effective and not fs.is_consolidated and fs.entity_id = any(ids)
  group by fs.entity_id
)
select coalesce(json_agg(json_build_array(
    e.krs, e.nip, e.regon, e.name, e.slug, e.legal_form, e.status, e.registered_at, e.share_capital,
    e.street, e.building_no, e.unit_no, e.postal_code, e.city, e.municipality, e.county, e.voivodeship,
    pk.c2007, pk.c2025,
    case when vat.entity_id is null then null
         else json_build_array(vat.status, vat.as_of_date, vat.registration_date, vat.removal_date) end,
    coalesce(banks.n, 0), flags.f, evs.ev, last_entry.d, fin.f
  ) order by e.krs), '[]'::json)
from ent e
left join pk on pk.entity_id = e.id
left join vat on vat.entity_id = e.id
left join banks on banks.entity_id = e.id
left join flags on flags.entity_id = e.id
left join evs on evs.entity_id = e.id
left join last_entry on last_entry.entity_id = e.id
left join fin on fin.entity_id = e.id
$$;
revoke execute on function public.web_company_rows(uuid[]) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Dane wspólne (v = 2), budowane do etl.web_meta_cache.
-- ---------------------------------------------------------------------
create or replace function public.web_meta_build()
returns json
language sql stable security definer set search_path = public as $$
with
ent as (select e.id, e.krs, e.name, e.slug, e.city, e.voivodeship, e.share_capital, e.status, e.registered_at
        from entity e where e.krs is not null),
prim as (select * from public.web_primary_pkd()),
has2025 as (
  select distinct ep.entity_id from entity_pkd ep join pkd_code p on p.id = ep.pkd_id and p.version = '2025'
  where ep.valid_to is null
),
fin_year as (select max(s.fiscal_year) as y from fs_summary s),
rev as (  -- przychody w najnowszym roku (do sum w branżach i regionach)
  select fs.entity_id, s.revenue
  from financial_statement fs
  join fs_summary s on s.statement_id = fs.id and not s.is_consolidated
  where fs.is_effective and not fs.is_consolidated and s.fiscal_year = (select y from fin_year)
),
fin_any as (select distinct fs.entity_id from financial_statement fs where fs.is_effective and not fs.is_consolidated),
own_roles as (select unnest(array['shareholder','general_partner','limited_partner','founder','beneficial_owner']) as role),
co_links as (
  select distinct on (h.krs, t.krs, r.role) h.krs as holder, t.krs as target, r.ownership_pct as pct, r.role::text as role
  from relationship r
  join ent t on t.id = r.target_entity_id
  join ent h on h.id = r.holder_entity_id
  where r.valid_to is null and h.id <> t.id
  order by h.krs, t.krs, r.role, r.ownership_pct nulls last
),
linked as (select holder as krs from co_links union select target from co_links)
select json_build_object(
  'v', 2,
  'fin_year', (select y from fin_year),
  'pkd', (select coalesce(json_agg(json_build_array(p.code, p.level, p.section, p.name, p.name_slug, par.code) order by p.code), '[]'::json)
          from pkd_code p left join pkd_code par on par.id = p.parent_id where p.version = '2007'),
  'pkd2025', (select coalesce(json_object_agg(code, name), '{}'::json) from pkd_code where version = '2025' and level = 'subclass'),
  'stats', json_build_object(
     'companies', (select count(*) from ent),
     'with_financials', (select count(*) from fin_any f join ent e on e.id = f.entity_id),
     'links', (select count(*) from relationship r join ent t on t.id = r.target_entity_id join ent h on h.id = r.holder_entity_id where r.valid_to is null),
     'last_entry', (select max(entry_date) from krs_entry)),
  -- liczba spółek i suma przychodów wg przeważającego kodu PKD 2007
  'codes', (select coalesce(json_object_agg(code, json_build_array(n, revenue)), '{}'::json) from (
     select pr.code, count(*) as n, coalesce(sum(rev.revenue), 0) as revenue
     from prim pr join ent e on e.id = pr.entity_id left join rev on rev.entity_id = e.id
     group by pr.code) x),
  'only2025', (select count(*) from ent e join has2025 h on h.entity_id = e.id
               where not exists (select 1 from prim pr where pr.entity_id = e.id)),
  -- [województwo, miasto, liczba spółek, suma przychodów]
  'cities', (select coalesce(json_agg(json_build_array(woj, city, n, revenue)), '[]'::json) from (
     select lower(e.voivodeship) as woj, upper(e.city) as city, count(*) as n, coalesce(sum(rev.revenue), 0) as revenue
     from ent e left join rev on rev.entity_id = e.id
     where e.voivodeship is not null and e.voivodeship <> ''
     group by 1, 2) x),
  -- [krs, entry_no, entry_date, summary] najnowszy wpis ~200 ostatnio zmienionych spółek
  'recent_entries', (select coalesce(json_agg(json_build_array(krs, entry_no, entry_date, summary) order by entry_date desc, entry_no desc), '[]'::json)
     from (
       select * from (
         select distinct on (k.entity_id) e.krs, k.entry_no, k.entry_date, k.summary
         from krs_entry k join ent e on e.id = k.entity_id
         where k.entry_date is not null
         order by k.entity_id, k.entry_date desc, k.entry_no desc
       ) y order by entry_date desc, entry_no desc limit 200
     ) x),
  -- powiązania kapitałowe spółka–spółka: [holder_krs, target_krs, pct, role]
  'links', (select coalesce(json_agg(json_build_array(holder, target, pct, role)), '[]'::json)
            from co_links where role in (select role from own_roles)),
  -- krótki opis spółek z powiązań: [krs, name, slug, city, voivodeship, share_capital, status, registered_at, pkd]
  'linked', (select coalesce(json_agg(json_build_array(e.krs, e.name, e.slug, e.city, e.voivodeship, e.share_capital, e.status, e.registered_at, pr.code)), '[]'::json)
             from linked l join ent e on e.krs = l.krs left join prim pr on pr.entity_id = e.id),
  'multiples', (select coalesce(json_agg(json_build_array(code, ev_ebitda, ev_sales, pe)), '[]'::json)
     from (select distinct on (m.pkd_id) p.code, m.ev_ebitda, m.ev_sales, m.pe
           from sector_multiple m join pkd_code p on p.id = m.pkd_id and p.version = '2007'
           order by m.pkd_id, m.as_of_date desc) x)
);
$$;
revoke execute on function public.web_meta_build() from public, anon, authenticated;

create table if not exists etl.web_meta_cache (
  id        smallint primary key default 1 check (id = 1),
  built_at  timestamptz not null default now(),
  data      json not null
);

create or replace function public.refresh_web_meta()
returns timestamptz
language plpgsql volatile security definer set search_path = public as $$
declare t timestamptz;
begin
  perform public.refresh_web_entity();
  insert into etl.web_meta_cache (id, built_at, data)
  values (1, now(), public.web_meta_build())
  on conflict (id) do update set built_at = excluded.built_at, data = excluded.data
  returning built_at into t;
  return t;
end;
$$;
revoke execute on function public.refresh_web_meta() from public, anon, authenticated;
grant execute on function public.refresh_web_meta() to etl_worker, service_role;

create or replace function public.web_meta()
returns json
language sql stable security definer set search_path = public as $$
  select coalesce((select data from etl.web_meta_cache where id = 1), public.web_meta_build());
$$;
comment on function public.web_meta() is
  'Dane wspólne strony (v = 2): słowniki PKD, liczniki, wpisy, powiązania spółka–spółka; czyta etl.web_meta_cache.';
revoke execute on function public.web_meta() from public;
grant execute on function public.web_meta() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- Spółki po numerach KRS (profil, porównanie, graf, grupa) – najwyżej 500.
-- ---------------------------------------------------------------------
create or replace function public.web_companies(krs text[])
returns json
language sql stable security definer set search_path = public as $$
  select public.web_company_rows(array(
    select e.id from entity e where e.krs = any(web_companies.krs[1:500]::bpchar[])));
$$;
grant execute on function public.web_companies(text[]) to anon, authenticated, service_role;


-- ---------------------------------------------------------------------
-- Wyszukiwarka: kandydaci (≤ lim) + liczba wszystkich trafień.
-- Kolejność i ostateczne punkty liczy strona (scoreCompany), tu tylko
-- zawężenie: numery KRS/NIP/REGON, wszystkie słowa w nazwie albo miasto.
-- ---------------------------------------------------------------------
create or replace function public.web_search(q text, woj text default null, status text default null,
                                             pkd text default null, lim integer default 300)
returns json
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  nq text := btrim(regexp_replace(coalesce(public.normalize_text(q), ''), '\s+', ' ', 'g'));
  digits text := regexp_replace(coalesce(q, ''), '[^0-9]', '', 'g');
  numq boolean := length(regexp_replace(coalesce(q, ''), '[^0-9]', '', 'g')) >= 3 and coalesce(q, '') ~ '^[0-9\s-]+$';
  name_cond text;
  filt text := '';
  hits text;
  result json;
begin
  lim := least(greatest(coalesce(lim, 300), 1), 500);
  if woj is not null then filt := filt || format(' and w.woj = lower(%L)', woj); end if;
  if status is not null then filt := filt || format(' and w.status = %L', status); end if;
  if pkd is not null then
    filt := filt || case when pkd ~ '^[A-Z]$' then format(' and w.section = %L', pkd)
                         else format(' and w.primary_code like %L', pkd || '%') end;
  end if;

  if numq then
    hits := format($q$
      select w.id, case when ltrim(e.krs, '0') = ltrim(%1$L, '0') or e.nip = %1$L or e.regon = %1$L then 3
                        when ltrim(e.krs, '0') like ltrim(%1$L, '0') || '%%' or e.nip like %1$L || '%%' or e.regon like %1$L || '%%' then 2
                        else 1 end::real as r
      from entity e join etl.web_entity w on w.id = e.id
      where (e.krs like %2$L or e.nip like %2$L or e.regon like %3$L) %4$s$q$,
      digits, '%' || digits || '%', digits || '%', filt);
  elsif nq = '' then
    hits := format('select w.id, 0::real as r from etl.web_entity w where true %s', filt);
  else
    -- każde słowo osobnym warunkiem LIKE ze stałą, żeby zadziałał indeks trigramowy entity_name_trgm
    select string_agg(format('e.name_norm like %L', '%' || t || '%'), ' and ')
      into name_cond
      from unnest(string_to_array(nq, ' ')) t where t <> '';
    hits := format($q$
      select w.id, (case when e.name_norm like %1$L then 2 else 0 end + similarity(e.name_norm, %2$L))::real as r
      from entity e join etl.web_entity w on w.id = e.id
      where %3$s %4$s
      union all
      select w.id, 0.5::real from etl.web_entity w where w.city_norm like %1$L %4$s$q$,
      nq || '%', nq, name_cond, filt);
  end if;

  execute format($q$
    with hits as (%1$s),
    agg as (select h.id, max(h.r) as r from hits h group by h.id)
    select json_build_object(
      'total', (select count(*) from agg),
      'rows', public.web_company_rows(array(
         select a.id from agg a join etl.web_entity w on w.id = a.id
         order by a.r desc, w.revenue desc nulls last, ltrim(w.name_norm)
         limit %2$s)))$q$, hits, lim)
    into result;
  return result;
end;
$$;
grant execute on function public.web_search(text, text, text, text, integer) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- Lista spółek z filtrami (region, branża, rankingi, podobne spółki).
-- ord: revenue | capital | oldest | newest | name
-- Zwraca {total, sections: [[sekcja, liczba]], rows}.
-- ---------------------------------------------------------------------
create or replace function public.web_list(woj text default null, city text default null, pkd text default null,
                                           has_fin boolean default false, active_only boolean default false,
                                           ord text default 'revenue', lim integer default 300)
returns json
language sql stable security definer set search_path = public as $$
with
f as (
  select w.* from etl.web_entity w
  where (web_list.woj is null or w.woj = lower(web_list.woj))
    and (web_list.city is null or w.city = upper(web_list.city))
    and (web_list.pkd is null or (case when web_list.pkd ~ '^[A-Z]$' then w.section = web_list.pkd
                                       else w.primary_code like web_list.pkd || '%' end))
    and (not web_list.active_only or w.status <> 'deregistered')
    and (not web_list.has_fin or w.has_fin)
    and (web_list.ord <> 'capital' or coalesce(w.capital, 0) > 0)
    and (web_list.ord not in ('oldest', 'newest') or w.registered_at is not null)
)
select json_build_object(
  'total', (select count(*) from f),
  'sections', (select coalesce(json_agg(json_build_array(section, n) order by n desc), '[]'::json)
               from (select section, count(*) as n from f where section is not null group by section) s),
  'rows', public.web_company_rows(array(
     select id from f
     order by case when web_list.ord = 'capital' then capital end desc nulls last,
              case when web_list.ord = 'oldest' then registered_at end asc nulls last,
              case when web_list.ord = 'newest' then registered_at end desc nulls last,
              case when web_list.ord = 'revenue' then revenue end desc nulls last,
              ltrim(name_norm)
     limit least(greatest(coalesce(web_list.lim, 300), 1), 500))));
$$;
grant execute on function public.web_list(text, text, text, boolean, boolean, text, integer) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- Powiązania spółek (po KRS) i osób (po id) – do profilu i grafu.
-- Tylko spółka–spółka i osoby widoczne publicznie (person_visibility).
-- Zwraca {rels: [[target_krs, holder_person, holder_krs, role, function_title,
--                 ownership_pct, shares_value, valid_from]], persons: [[id, first, last, mock]]}.
-- ---------------------------------------------------------------------
create or replace function public.web_relations(krs text[], person_ids uuid[] default '{}')
returns json
language sql stable security definer set search_path = public as $$
with
vis as (select public.person_visibility() as v),
sel as (select e.id from entity e where e.krs = any(web_relations.krs[1:300]::bpchar[])),
r as (
  select r.id, r.target_entity_id, r.holder_entity_id, r.holder_person_id, r.role, r.function_title,
         r.ownership_pct, r.shares_value, r.valid_from
  from relationship r where r.valid_to is null and r.target_entity_id in (select id from sel)
  union
  select r.id, r.target_entity_id, r.holder_entity_id, r.holder_person_id, r.role, r.function_title,
         r.ownership_pct, r.shares_value, r.valid_from
  from relationship r where r.holder_entity_id in (select id from sel) and r.valid_to is null
  union
  select r.id, r.target_entity_id, r.holder_entity_id, r.holder_person_id, r.role, r.function_title,
         r.ownership_pct, r.shares_value, r.valid_from
  from relationship r where r.holder_person_id = any(person_ids[1:300]) and r.valid_to is null
),
relrows as (
  select t.krs as target, p.id as person_id, h.krs as holder, r.role, r.function_title,
         r.ownership_pct, r.shares_value, r.valid_from, p.first_name, p.last_name, p.data_origin
  from r
  cross join vis
  join entity t on t.id = r.target_entity_id and t.krs is not null
  left join entity h on h.id = r.holder_entity_id and h.krs is not null
  -- osoba tylko wtedy, gdy jest widoczna publicznie (ta sama reguła co person_is_visible)
  left join person p on p.id = r.holder_person_id
                    and (vis.v = 'all' or (vis.v = 'mock_only' and p.data_origin = 'mock'))
  where p.id is not null or h.krs is not null
  limit 3000
)
select json_build_object(
  'rels', (select coalesce(json_agg(json_build_array(target, person_id, holder, role, function_title,
                                                      ownership_pct, shares_value, valid_from)), '[]'::json) from relrows),
  'persons', (select coalesce(json_agg(distinct jsonb_build_array(person_id, first_name, last_name, data_origin = 'mock')), '[]'::json)
              from relrows where person_id is not null));
$$;
grant execute on function public.web_relations(text[], uuid[]) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- Mapa strony: spółki ze sprawozdaniem finansowym [krs, slug, lastmod].
-- ---------------------------------------------------------------------
create or replace function public.web_sitemap_companies()
returns json
language sql stable security definer set search_path = public as $$
  select coalesce(json_agg(json_build_array(e.krs, e.slug,
           (select max(k.entry_date) from krs_entry k where k.entity_id = e.id))), '[]'::json)
  from entity e
  where e.krs is not null
    and exists (select 1 from financial_statement fs where fs.entity_id = e.id and fs.is_effective and not fs.is_consolidated);
$$;
grant execute on function public.web_sitemap_companies() to anon, authenticated, service_role;

select public.refresh_web_meta();
