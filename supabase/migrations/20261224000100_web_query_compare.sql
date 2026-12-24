-- =====================================================================
-- KRS Scaner :: wyszukiwarka zaawansowana, porównanie grup spółek
--               i pozycja spółki na tle branży/regionu
--
-- Wszystko liczy się na wąskiej tabeli etl.web_entity (jeden wiersz na
-- spółkę z KRS, odświeżana przez refresh_web_meta() po każdym przebiegu
-- ETL). Tabela dostaje kilka małych kolumn (forma prawna, NIP/REGON,
-- liczby osób w zarządzie, wspólników, spółek-udziałowców, spółek
-- zależnych, kodów PKD) – ok. 3 MB przy 60 tys. spółek, bez nowych
-- indeksów: pełny przegląd 60 tys. wąskich wierszy trwa kilkadziesiąt ms.
--
-- Funkcje dla strony (anon, SECURITY DEFINER, bez danych osób):
--   * web_query(p)            – lista spółek z dowolnym zestawem filtrów,
--                               sortowaniem, stronicowaniem i licznikami
--                               (fasetami) dla zawężonego zbioru;
--   * web_segments(segs)      – statystyki do 4 grup spółek opisanych
--                               tymi samymi filtrami (porównanie branż,
--                               regionów, form prawnych, roczników);
--   * web_company_position(k) – percentyle kapitału, wieku, wielkości
--                               zarządu i liczby wspólników spółki na tle
--                               jej działu PKD, województwa i całej bazy.
--
-- Format filtrów (jsonb, wszystkie pola opcjonalne):
--   q          nazwa / KRS / NIP / REGON / miasto
--   pkd        litera sekcji albo prefiks kodu PKD 2007 przeważającego ("56", "56.10")
--   woj, city  województwo, miasto
--   status     ["active","in_liquidation","in_bankruptcy"]
--   form       ["sp_zoo","sa",...]
--   cap_min, cap_max     kapitał zakładowy w zł
--   reg_from, reg_to     rok wpisu do KRS
--   board_min, board_max liczba osób w zarządzie
--   grp        "any" (w grupie kapitałowej) | "parent" (ma spółki zależne)
--              | "sub" (udziałowcem jest spółka) | "none"
--   proxy      true = ma prokurenta
--   rev_min, rev_max     przychody z ostatniego sprawozdania w zł
-- =====================================================================

alter table etl.web_entity
  add column if not exists legal_form    text,
  add column if not exists nip           text,
  add column if not exists regon         text,
  add column if not exists board         smallint not null default 0,
  add column if not exists shareholders  smallint not null default 0,
  add column if not exists corp_holders  smallint not null default 0,
  add column if not exists subsidiaries  smallint not null default 0,
  add column if not exists pkd_count     smallint not null default 0,
  add column if not exists has_proxy     boolean  not null default false;

create or replace function public.refresh_web_entity()
returns integer
language plpgsql volatile security definer set search_path = public as $$
declare n integer;
begin
  -- delete + insert zamiast truncate: czytający stronę nie czekają na blokadę
  delete from etl.web_entity;
  insert into etl.web_entity (id, krs, name_norm, primary_code, section, woj, city, city_norm, status,
                              has_fin, revenue, capital, registered_at, legal_form, nip, regon,
                              board, shareholders, corp_holders, subsidiaries, pkd_count, has_proxy)
  with
  rel as (
    select r.target_entity_id as id,
           count(*) filter (where r.role in ('board_president', 'board_member')) as board,
           count(*) filter (where r.role in ('shareholder', 'general_partner', 'limited_partner', 'founder')) as shareholders,
           count(distinct r.holder_entity_id) filter (where r.role in ('shareholder', 'general_partner', 'limited_partner', 'founder')
                                                       and r.holder_entity_id is not null) as corp_holders,
           bool_or(r.role = 'proxy') as has_proxy
    from relationship r
    where r.valid_to is null
    group by r.target_entity_id
  ),
  subs as (
    select r.holder_entity_id as id, count(distinct r.target_entity_id) as n
    from relationship r
    where r.valid_to is null and r.holder_entity_id is not null and r.holder_entity_id <> r.target_entity_id
      and r.role in ('shareholder', 'general_partner', 'limited_partner', 'founder')
    group by r.holder_entity_id
  ),
  pk as (
    select ep.entity_id as id, count(*) as n
    from entity_pkd ep join pkd_code p on p.id = ep.pkd_id and p.version = '2007'
    where ep.valid_to is null
    group by ep.entity_id
  )
  select e.id, e.krs, e.name_norm, pr.code, pr.section, lower(e.voivodeship), upper(e.city),
         public.normalize_text(e.city), e.status::text,
         exists (select 1 from financial_statement fs where fs.entity_id = e.id and fs.is_effective and not fs.is_consolidated),
         e.latest_revenue, e.share_capital, e.registered_at, e.legal_form::text, e.nip, e.regon,
         least(coalesce(rel.board, 0), 32767), least(coalesce(rel.shareholders, 0), 32767),
         least(coalesce(rel.corp_holders, 0), 32767), least(coalesce(subs.n, 0), 32767),
         least(coalesce(pk.n, 0), 32767), coalesce(rel.has_proxy, false)
  from entity e
  left join public.web_primary_pkd() pr on pr.entity_id = e.id
  left join rel on rel.id = e.id
  left join subs on subs.id = e.id
  left join pk on pk.id = e.id
  where e.krs is not null;
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke execute on function public.refresh_web_entity() from public, anon, authenticated;
grant execute on function public.refresh_web_entity() to etl_worker, service_role;

-- ---------------------------------------------------------------------
-- Wspólny filtr: wiersze etl.web_entity spełniające filtry z p.
-- ---------------------------------------------------------------------
create or replace function public.web_filter(p jsonb)
returns setof etl.web_entity
language sql stable security definer set search_path = public as $$
with prm as (
  select btrim(regexp_replace(coalesce(public.normalize_text(p->>'q'), ''), '\s+', ' ', 'g')) as nq,
         regexp_replace(coalesce(p->>'q', ''), '[^0-9]', '', 'g') as digits,
         coalesce(p->>'q', '') ~ '^[0-9\s-]+$' and length(regexp_replace(coalesce(p->>'q', ''), '[^0-9]', '', 'g')) >= 3 as numq,
         nullif(p->>'pkd', '') as pkd,
         case when jsonb_typeof(p->'status') = 'array' and jsonb_array_length(p->'status') > 0
              then array(select jsonb_array_elements_text(p->'status')) end as st,
         case when jsonb_typeof(p->'form') = 'array' and jsonb_array_length(p->'form') > 0
              then array(select jsonb_array_elements_text(p->'form')) end as fm
)
select w.*
from etl.web_entity w, prm
where (prm.nq = '' or (
         case when prm.numq
              then w.krs like '%' || prm.digits || '%' or w.nip like prm.digits || '%' or w.regon like prm.digits || '%'
              else w.name_norm like all (array(select '%' || t || '%' from unnest(string_to_array(prm.nq, ' ')) t where t <> ''))
                   or w.city_norm like prm.nq || '%'
         end))
  and (prm.pkd is null or case when prm.pkd ~ '^[A-Z]$' then w.section = prm.pkd else w.primary_code like prm.pkd || '%' end)
  and (nullif(p->>'woj', '') is null or w.woj = lower(p->>'woj'))
  and (nullif(p->>'city', '') is null or w.city = upper(p->>'city'))
  and (prm.st is null or w.status = any(prm.st))
  and (prm.fm is null or w.legal_form = any(prm.fm))
  and (p->>'cap_min' is null or w.capital >= (p->>'cap_min')::numeric)
  and (p->>'cap_max' is null or w.capital <= (p->>'cap_max')::numeric)
  and (p->>'reg_from' is null or w.registered_at >= make_date((p->>'reg_from')::int, 1, 1))
  and (p->>'reg_to' is null or w.registered_at < make_date((p->>'reg_to')::int + 1, 1, 1))
  and (p->>'board_min' is null or w.board >= (p->>'board_min')::int)
  and (p->>'board_max' is null or w.board <= (p->>'board_max')::int)
  and (case p->>'grp'
         when 'any' then w.corp_holders > 0 or w.subsidiaries > 0
         when 'parent' then w.subsidiaries > 0
         when 'sub' then w.corp_holders > 0
         when 'none' then w.corp_holders = 0 and w.subsidiaries = 0
         else true end)
  and (coalesce((p->>'proxy')::boolean, false) = false or w.has_proxy)
  and (p->>'rev_min' is null or w.revenue >= (p->>'rev_min')::numeric)
  and (p->>'rev_max' is null or w.revenue <= (p->>'rev_max')::numeric)
$$;
revoke execute on function public.web_filter(jsonb) from public, anon, authenticated;

-- Przedział kapitału (do faset i rozkładów): 0 brak, 1 <5 tys., 2 5 tys., 3 do 50 tys.,
-- 4 do 500 tys., 5 do 5 mln, 6 powyżej 5 mln.
create or replace function public.web_cap_bucket(c numeric)
returns smallint language sql immutable as $$
  select case when c is null or c <= 0 then 0 when c < 5000 then 1 when c = 5000 then 2
              when c <= 50000 then 3 when c <= 500000 then 4 when c <= 5000000 then 5 else 6 end::smallint
$$;

-- ---------------------------------------------------------------------
-- Lista spółek: {total, facets, rows, metrics}.
--   p.ord: relevance | name | capital | capital_asc | oldest | newest
--          | board | shareholders | subsidiaries
--   p.lim (1–500, domyślnie 50), p.off (domyślnie 0)
--   facets: {form, status, section, woj, cap, decade} – [[klucz, liczba]]
--   metrics: [[krs, zarząd, wspólnicy, spółki-udziałowcy, spółki zależne, liczba PKD, prokura]]
-- ---------------------------------------------------------------------
create or replace function public.web_query(p jsonb)
returns json
language sql stable security definer set search_path = public as $$
with
f as materialized (select * from public.web_filter(p)),
prm as (
  select btrim(regexp_replace(coalesce(public.normalize_text(p->>'q'), ''), '\s+', ' ', 'g')) as nq,
         coalesce(nullif(p->>'ord', ''), case when coalesce(p->>'q', '') <> '' then 'relevance' else 'capital' end) as ord,
         least(greatest(coalesce((p->>'lim')::int, 50), 1), 500) as lim,
         least(greatest(coalesce((p->>'off')::int, 0), 0), 100000) as off
),
page as (
  select f.id, f.krs, f.board, f.shareholders, f.corp_holders, f.subsidiaries, f.pkd_count, f.has_proxy,
         row_number() over () as rn
  from (
    select f.* from f, prm
    order by
      case when prm.ord = 'relevance' and prm.nq <> '' then (f.name_norm like prm.nq || '%')::int end desc nulls last,
      case when prm.ord = 'relevance' then (f.status = 'active')::int end desc nulls last,
      case when prm.ord = 'capital' then f.capital end desc nulls last,
      case when prm.ord = 'capital_asc' then f.capital end asc nulls last,
      case when prm.ord = 'oldest' then f.registered_at end asc nulls last,
      case when prm.ord = 'newest' then f.registered_at end desc nulls last,
      case when prm.ord = 'board' then f.board end desc,
      case when prm.ord = 'shareholders' then f.shareholders end desc,
      case when prm.ord = 'subsidiaries' then f.subsidiaries end desc,
      case when prm.ord = 'relevance' then length(f.name_norm) end asc,
      ltrim(f.name_norm), f.krs
    offset (select off from prm) limit (select lim from prm)
  ) f
)
select json_build_object(
  'total', (select count(*) from f),
  'facets', json_build_object(
    'form',    (select coalesce(json_agg(json_build_array(k, n) order by n desc), '[]'::json)
                from (select legal_form as k, count(*) as n from f where legal_form is not null group by 1) x),
    'status',  (select coalesce(json_agg(json_build_array(k, n) order by n desc), '[]'::json)
                from (select status as k, count(*) as n from f group by 1) x),
    'section', (select coalesce(json_agg(json_build_array(k, n) order by n desc), '[]'::json)
                from (select section as k, count(*) as n from f where section is not null group by 1) x),
    'woj',     (select coalesce(json_agg(json_build_array(k, n) order by n desc), '[]'::json)
                from (select woj as k, count(*) as n from f where woj is not null and woj <> '' group by 1) x),
    'cap',     (select coalesce(json_agg(json_build_array(k, n) order by k), '[]'::json)
                from (select public.web_cap_bucket(capital) as k, count(*) as n from f group by 1) x),
    'decade',  (select coalesce(json_agg(json_build_array(k, n) order by k), '[]'::json)
                from (select (extract(year from registered_at)::int / 5) * 5 as k, count(*) as n
                      from f where registered_at is not null group by 1) x)),
  'rows', public.web_company_rows(array(select id from page order by rn)),
  'metrics', (select coalesce(json_agg(json_build_array(krs, board, shareholders, corp_holders, subsidiaries, pkd_count, has_proxy) order by rn), '[]'::json)
              from page)
);
$$;
comment on function public.web_query(jsonb) is
  'Wyszukiwarka zaawansowana: filtry, sortowanie, stronicowanie i fasety na etl.web_entity.';
revoke execute on function public.web_query(jsonb) from public;
grant execute on function public.web_query(jsonb) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- Statystyki 1–4 grup spółek (segmentów) opisanych filtrami web_filter.
-- Zwraca tablicę obiektów w kolejności segmentów.
-- ---------------------------------------------------------------------
create or replace function public.web_segments(segs jsonb)
returns json
language sql stable security definer set search_path = public as $$
select coalesce(json_agg(s.stats order by s.i), '[]'::json)
from (
  select seg.i, (
    with f as materialized (select * from public.web_filter(seg.p - 'q')),
    cap as (select capital as c from f where capital > 0)
    select json_build_object(
      'n', (select count(*) from f),
      'status', (select coalesce(json_object_agg(status, n), '{}'::json) from (select status, count(*) n from f group by 1) x),
      'form', (select coalesce(json_agg(json_build_array(k, n) order by n desc), '[]'::json)
               from (select legal_form k, count(*) n from f where legal_form is not null group by 1) x),
      'cap', (select json_build_object(
                'n', count(*),
                'p25', percentile_cont(0.25) within group (order by c),
                'p50', percentile_cont(0.5) within group (order by c),
                'p75', percentile_cont(0.75) within group (order by c),
                'p90', percentile_cont(0.9) within group (order by c),
                'sum', sum(c)) from cap),
      'cap_buckets', (select coalesce(json_agg(json_build_array(k, n) order by k), '[]'::json)
                      from (select public.web_cap_bucket(capital) k, count(*) n from f group by 1) x),
      'age', (select json_build_object(
                'n', count(*),
                'p50', percentile_cont(0.5) within group (order by (current_date - registered_at) / 365.25),
                'p25', percentile_cont(0.25) within group (order by (current_date - registered_at) / 365.25),
                'p75', percentile_cont(0.75) within group (order by (current_date - registered_at) / 365.25))
              from f where registered_at is not null),
      'reg_years', (select coalesce(json_agg(json_build_array(y, n) order by y), '[]'::json)
                    from (select extract(year from registered_at)::int y, count(*) n
                          from f where registered_at is not null group by 1) x),
      'board', (select json_build_object(
                  'avg', avg(board) filter (where board > 0),
                  'p50', percentile_cont(0.5) within group (order by board) filter (where board > 0),
                  'one', count(*) filter (where board = 1),
                  'known', count(*) filter (where board > 0)) from f),
      'shareholders', (select json_build_object(
                  'avg', avg(shareholders) filter (where shareholders > 0),
                  'one', count(*) filter (where shareholders = 1),
                  'known', count(*) filter (where shareholders > 0)) from f),
      'corp_holder', (select count(*) from f where corp_holders > 0),
      'parent', (select count(*) from f where subsidiaries > 0),
      'multi_pkd', (select count(*) from f where pkd_count >= 2),
      'pkd_avg', (select avg(pkd_count) filter (where pkd_count > 0) from f),
      'proxy', (select count(*) from f where has_proxy),
      'cities', (select coalesce(json_agg(json_build_array(k, n) order by n desc), '[]'::json)
                 from (select city k, count(*) n from f where city is not null and city <> '' group by 1 order by 2 desc limit 8) x),
      'divisions', (select coalesce(json_agg(json_build_array(k, n) order by n desc), '[]'::json)
                    from (select left(primary_code, 2) k, count(*) n from f where primary_code is not null group by 1 order by 2 desc limit 8) x)
    )
  ) as stats
  from jsonb_array_elements(case when jsonb_typeof(segs) = 'array' then segs else '[]'::jsonb end)
       with ordinality as seg(p, i)
  where seg.i <= 4
) s;
$$;
comment on function public.web_segments(jsonb) is
  'Porównanie do 4 grup spółek (filtry jak web_query): liczebność, statusy, formy, kapitał, wiek, rejestracje w latach, zarząd, grupy kapitałowe.';
revoke execute on function public.web_segments(jsonb) from public;
grant execute on function public.web_segments(jsonb) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------
-- Pozycja spółek na tle działu PKD, województwa i całej bazy.
-- Dla każdej spółki: {krs, division, woj, board, shareholders, corp_holders,
--   subsidiaries, pkd_count, has_proxy, groups: [{scope, n, metrics: {capital|age|board|shareholders:
--   {pct, median}}}]}, pct = percentyl (0–100): odsetek spółek z mniejszą wartością + połowa
--   remisów; dla wieku: odsetek spółek młodszych (100 = najstarsza).
-- ---------------------------------------------------------------------
create or replace function public.web_company_position(krs text[])
returns json
language sql stable security definer set search_path = public as $$
with
me as (
  select w.*, left(w.primary_code, 2) as division,
         (current_date - w.registered_at) / 365.25 as age
  from etl.web_entity w
  where w.krs = any(web_company_position.krs[1:8]::bpchar[])
),
scopes as (
  select me.krs, s.scope, s.key from me,
  lateral (values ('division', me.division), ('woj', me.woj), ('all', 'all')) s(scope, key)
  where s.key is not null and s.key <> ''
),
calc as (
  select sc.krs, sc.scope, sc.key,
         (select json_build_object(
            'n', count(*),
            'metrics', json_build_object(
              'capital', json_build_object(
                 'pct', case when m.capital > 0 then round(100.0 * (count(*) filter (where w.capital > 0 and w.capital < m.capital) + 0.5 * count(*) filter (where w.capital = m.capital))
                                                        / nullif(count(*) filter (where w.capital > 0), 0)) end,
                 'median', percentile_cont(0.5) within group (order by w.capital) filter (where w.capital > 0)),
              'age', json_build_object(
                 'pct', case when m.registered_at is not null then round(100.0 * (count(*) filter (where w.registered_at > m.registered_at) + 0.5 * count(*) filter (where w.registered_at = m.registered_at))
                                                                     / nullif(count(*) filter (where w.registered_at is not null), 0)) end,
                 'median', percentile_cont(0.5) within group (order by (current_date - w.registered_at) / 365.25) filter (where w.registered_at is not null)),
              'board', json_build_object(
                 'pct', case when m.board > 0 then round(100.0 * (count(*) filter (where w.board > 0 and w.board < m.board) + 0.5 * count(*) filter (where w.board = m.board))
                                                      / nullif(count(*) filter (where w.board > 0), 0)) end,
                 'median', percentile_cont(0.5) within group (order by w.board) filter (where w.board > 0)),
              'shareholders', json_build_object(
                 'pct', case when m.shareholders > 0 then round(100.0 * (count(*) filter (where w.shareholders > 0 and w.shareholders < m.shareholders) + 0.5 * count(*) filter (where w.shareholders = m.shareholders))
                                                             / nullif(count(*) filter (where w.shareholders > 0), 0)) end,
                 'median', percentile_cont(0.5) within group (order by w.shareholders) filter (where w.shareholders > 0))))
          from etl.web_entity w
          where case sc.scope when 'division' then w.primary_code like sc.key || '%'
                              when 'woj' then w.woj = sc.key else true end) as stats
  from scopes sc join me m on m.krs = sc.krs
)
select coalesce(json_agg(json_build_object(
  'krs', me.krs, 'division', me.division, 'woj', me.woj,
  'board', me.board, 'shareholders', me.shareholders, 'corp_holders', me.corp_holders,
  'subsidiaries', me.subsidiaries, 'pkd_count', me.pkd_count, 'has_proxy', me.has_proxy,
  'groups', (select coalesce(json_agg(json_build_object('scope', c.scope, 'key', c.key) :: jsonb || c.stats::jsonb
                                       order by array_position(array['division','woj','all'], c.scope)), '[]'::json)
             from calc c where c.krs = me.krs)
)), '[]'::json)
from me;
$$;
comment on function public.web_company_position(text[]) is
  'Percentyle kapitału, wieku, zarządu i liczby wspólników spółek (do 8) na tle działu PKD, województwa i całej bazy.';
revoke execute on function public.web_company_position(text[]) from public;
grant execute on function public.web_company_position(text[]) to anon, authenticated, service_role;

select public.refresh_web_meta();
