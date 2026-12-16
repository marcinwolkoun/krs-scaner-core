-- =====================================================================
-- KRS Scaner :: web_snapshot – cała migawka danych dla strony w JEDNYM zapytaniu
--
-- Strona (Cloudflare Workers, plan Free) może wykonać najwyżej 50 zapytań
-- wychodzących na jedno żądanie. Wcześniejsze stronicowanie tabel po 1000
-- wierszy przy ~11 tys. spółek potrzebowało ponad 100 zapytań i każda
-- strona z danymi kończyła się błędem 500.
--
-- Funkcja zwraca zwarty JSON (wiersze jako tablice, KRS zamiast UUID,
-- kody PKD jako tekst). Działa jako SECURITY DEFINER, bo polityka RLS na
-- relationship sprawdza widoczność osoby osobno dla każdego wiersza i przy
-- ~37 tys. powiązań zapytanie anon przekraczało limit czasu. Zamiast tego
-- funkcja stosuje tę samą regułę widoczności osób (person_visibility) raz,
-- jawnie: niewidoczne osoby i ich powiązania nie trafiają do wyniku.
-- Pozostałe tabele mają dla anon politykę odczytu "using (true)".
-- Pełna historia wpisów KRS i sposób reprezentacji nie wchodzą do migawki:
-- strona pobiera je osobno dla jednej spółki na jej profilu.
--
-- Budowa migawki trwa ~1 s przy 11 tys. spółek i rośnie z bazą, a rola anon
-- ma limit 3 s na zapytanie. Dlatego gotowy JSON leży w etl.web_snapshot_cache:
--   * public.refresh_web_snapshot() – przebudowuje go (wywołuje worker ETL
--     na końcu każdego przebiegu, tylko etl_worker/service_role),
--   * public.web_snapshot() – czyta go (anon); gdy pamięci podręcznej jeszcze
--     nie ma, buduje migawkę na bieżąco.
-- =====================================================================

create or replace function public.web_snapshot_build()
returns json
language sql
stable
security definer
set search_path = public
as $$
with
vis as (select public.person_visibility() as v),
vp as (  -- osoby widoczne publicznie, ta sama reguła co public.person_is_visible()
  select p.id, p.first_name, p.last_name, p.data_origin
  from person p, vis
  where vis.v = 'all' or (vis.v = 'mock_only' and p.data_origin = 'mock')
),
ent as (
  select e.id, e.krs, e.nip, e.regon, e.name, e.slug, e.legal_form, e.status,
         e.registered_at, e.share_capital, e.street, e.building_no, e.unit_no,
         e.postal_code, e.city, e.municipality, e.county, e.voivodeship
  from entity e
  where e.krs is not null
),
pk as (  -- kody PKD spółki: "kod" albo "kod*" dla przeważającego, wersja 2007 i 2025 osobno
  select ep.entity_id,
         string_agg(case when p.version = '2007' then p.code || case when ep.is_primary then '*' else '' end end, ',') as c2007,
         string_agg(case when p.version = '2025' then p.code || case when ep.is_primary then '*' else '' end end, ',') as c2025
  from entity_pkd ep
  join pkd_code p on p.id = ep.pkd_id
  where ep.valid_to is null
  group by ep.entity_id
),
vat as (
  select distinct on (entity_id) entity_id, status, as_of_date, registration_date, removal_date
  from vat_check
  order by entity_id, as_of_date desc
),
banks as (
  select entity_id, count(*)::int as n from bank_account group by entity_id
),
flags as (
  select entity_id, json_agg(json_build_array(flag, severity, raised_at, details)) as f
  from risk_flag where cleared_at is null group by entity_id
),
evs as (
  select entity_id, json_agg(json_build_array(occurred_at, kind, title) order by occurred_at desc) as ev
  from (
    select entity_id, occurred_at, kind, title,
           row_number() over (partition by entity_id order by occurred_at desc) as rn
    from entity_event
  ) x where rn <= 50 group by entity_id
),
last_entry as (
  select entity_id, max(entry_date) as d from krs_entry group by entity_id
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
  where fs.is_effective and not fs.is_consolidated
  group by fs.entity_id
)
select json_build_object(
  'v', 1,
  'pkd', (select coalesce(json_agg(json_build_array(p.code, p.level, p.section, p.name, p.name_slug, par.code) order by p.code), '[]'::json)
          from pkd_code p left join pkd_code par on par.id = p.parent_id where p.version = '2007'),
  'pkd2025', (select coalesce(json_object_agg(code, name), '{}'::json) from pkd_code where version = '2025' and level = 'subclass'),
  'companies', (select coalesce(json_agg(json_build_array(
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
     left join fin on fin.entity_id = e.id),
  -- najnowsze wpisy do KRS dla strony głównej (jeden na spółkę)
  'recent_entries', (select coalesce(json_agg(json_build_array(krs, entry_no, entry_date, summary) order by entry_date desc, entry_no desc), '[]'::json)
     from (
       select * from (
         select distinct on (k.entity_id) e.krs, k.entry_no, k.entry_date, k.summary
         from krs_entry k join ent e on e.id = k.entity_id
         where k.entry_date is not null
         order by k.entity_id, k.entry_date desc, k.entry_no desc
       ) y order by entry_date desc, entry_no desc limit 200
     ) x),
  -- powiązania spółka–spółka oraz z osobami widocznymi publicznie
  'relationships', (select coalesce(json_agg(json_build_array(
        t.krs, r.holder_person_id, h.krs, r.role, r.function_title, r.ownership_pct, r.shares_value, r.valid_from
      )), '[]'::json)
     from relationship r
     join ent t on t.id = r.target_entity_id
     left join ent h on h.id = r.holder_entity_id
     left join vp on vp.id = r.holder_person_id
     where r.valid_to is null and (vp.id is not null or h.krs is not null)),
  'persons', (select coalesce(json_agg(json_build_array(p.id, p.first_name, p.last_name, p.data_origin = 'mock')), '[]'::json)
     from vp p
     where exists (select 1 from relationship r where r.holder_person_id = p.id and r.valid_to is null)),
  'multiples', (select coalesce(json_agg(json_build_array(code, ev_ebitda, ev_sales, pe)), '[]'::json)
     from (select distinct on (m.pkd_id) p.code, m.ev_ebitda, m.ev_sales, m.pe
           from sector_multiple m join pkd_code p on p.id = m.pkd_id and p.version = '2007'
           order by m.pkd_id, m.as_of_date desc) x)
);
$$;

comment on function public.web_snapshot_build() is
  'Buduje zwartą migawkę danych publicznych dla strony; osoby wg person_visibility. Wywoływana przez refresh_web_snapshot().';
revoke execute on function public.web_snapshot_build() from public, anon, authenticated;

create table if not exists etl.web_snapshot_cache (
  id        smallint primary key default 1 check (id = 1),
  built_at  timestamptz not null default now(),
  data      json not null
);

create or replace function public.refresh_web_snapshot()
returns timestamptz
language sql
volatile
security definer
set search_path = public
as $$
  insert into etl.web_snapshot_cache (id, built_at, data)
  values (1, now(), public.web_snapshot_build())
  on conflict (id) do update set built_at = excluded.built_at, data = excluded.data
  returning built_at;
$$;
revoke execute on function public.refresh_web_snapshot() from public, anon, authenticated;
grant execute on function public.refresh_web_snapshot() to etl_worker, service_role;

create or replace function public.web_snapshot()
returns json
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select data from etl.web_snapshot_cache where id = 1), public.web_snapshot_build());
$$;
comment on function public.web_snapshot() is
  'Zwarta migawka danych publicznych dla strony (jedno zapytanie zamiast stronicowania tabel); czyta etl.web_snapshot_cache.';
revoke execute on function public.web_snapshot() from public;
grant execute on function public.web_snapshot() to anon, authenticated, service_role;

select public.refresh_web_snapshot();
