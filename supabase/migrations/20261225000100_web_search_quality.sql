-- Lepsze wyszukiwanie spółek po nazwie i numerach, bez nowych indeksów (baza blisko limitu Free).
-- Zmierzone na 25 losowych spółkach × 11 wariantów zapytań (szukana spółka w pierwszej piątce):
--   literówka 1/25, nazwa z miastem 2/25, NIP z „PL” 0/25, „KRS 680967” 0/25.
-- Jedna funkcja web_text_hits(q) dopasowuje tekst i liczy trafność; korzystają z niej
-- web_filter (wyszukiwarka, eksport, porównania), web_query (kolejność „trafność”) i web_search (podpowiedzi).
-- Zmiany w dopasowaniu:
--   1. Numery: prefiks KRS/NIP/REGON/PL i znaki „:-./#” przed cyframi są pomijane.
--   2. Słowa formy prawnej („sp.”, „z o.o.”, „S.A.”, „spółka”…) nie muszą występować w nazwie,
--      o ile zostaje inne słowo.
--   3. Słowa mogą trafiać w nazwę albo w miejscowość („avocado szczecin”), co najmniej jedno w nazwę.
--   4. Gdy nic nie pasuje: dopasowanie przybliżone pg_trgm (literówki) z indeksu entity_name_trgm.
--   5. Słowo na początku wyrazu waży więcej niż w środku („active” przed „inactive”).

create or replace function public.web_text_hits(q text)
returns table(id uuid, r real)
language plpgsql
volatile
security definer
set search_path = public, extensions
as $$
declare
  raw text := btrim(coalesce(q, ''));
  numraw text := regexp_replace(raw, '^(krs|nip|regon|pl)[\s:.#-]*', '', 'i');
  digits text := regexp_replace(numraw, '[^0-9]', '', 'g');
  numq boolean := length(digits) >= 3 and numraw ~ '^(pl)?[0-9\s./-]+$';
  nq text := btrim(regexp_replace(coalesce(public.normalize_text(raw), ''), '\s+', ' ', 'g'));
  stop text[] := array['sp','spolka','spolki','z','o','oo','zoo','s','a','sa','k','sk','spk','ska','j','sj','spj','sc','p','pa',
                       'ograniczona','odpowiedzialnoscia','akcyjna','komandytowa','komandytowo','jawna','cywilna','partnerska'];
  core text[];
  coreq text;
  name_all text;
  name_any text;
  mixed text;
  wordstart text;
  fuzzy text;
  sql text;
  n bigint;
begin
  if numq then
    return query
      select e.id, (case when ltrim(e.krs, '0') = ltrim(digits, '0') or e.nip = digits or e.regon = digits then 3
                         when ltrim(e.krs, '0') like ltrim(digits, '0') || '%' or e.nip like digits || '%' or e.regon like digits || '%' then 2
                         else 1 end)::real
      from entity e
      where e.krs like '%' || digits || '%' or e.nip like '%' || digits || '%' or e.regon like digits || '%';
    return;
  end if;
  if nq = '' then return; end if;

  core := array(select t from unnest(string_to_array(nq, ' ')) t where t <> '' and not t = any(stop));
  if cardinality(core) = 0 then core := array(select t from unnest(string_to_array(nq, ' ')) t where t <> ''); end if;
  coreq := array_to_string(core, ' ');

  select string_agg(format('e.name_norm like %L', '%' || t || '%'), ' and '),
         string_agg(format('e.name_norm like %L', '%' || t || '%'), ' or '),
         string_agg(format('(e.name_norm like %L or w.city_norm like %L)', '%' || t || '%', '%' || t || '%'), ' and '),
         string_agg(format('case when (%L || e.name_norm) like %L then 0.3 else 0 end', ' ', '% ' || t || '%'), ' + '),
         string_agg(format('word_similarity(%L, e.name_norm)', t), ' + ')
    into name_all, name_any, mixed, wordstart, fuzzy
    from unnest(core) t;

  -- Kolejność: cała nazwa od początku (≥ 3) > wszystkie słowa w nazwie (≥ 2) > nazwa + miejscowość (≥ 1)
  -- > sama miejscowość (0,5); w obrębie grupy słowa od początku wyrazu i podobieństwo nazwy.
  sql := format($q$
    select e.id, (2 + case when e.name_norm like %1$L then 1 else 0 end + %4$s + similarity(e.name_norm, %2$L))::real
    from entity e where %3$s
    union all
    select w.id, 0.5::real from etl.web_entity w where w.city_norm like %1$L$q$,
    coreq || '%', coreq, name_all, wordstart);
  if cardinality(core) >= 2 then
    sql := sql || format($q$
      union all
      select e.id, (1 + %3$s + similarity(e.name_norm, %4$L))::real
      from entity e join etl.web_entity w on w.id = e.id
      where (%1$s) and %2$s$q$, name_any, mixed, wordstart, coreq);
  end if;

  return query execute sql;
  get diagnostics n = row_count;
  if n > 0 or length(coreq) < 4 then return; end if;

  -- Literówki: dopasowanie przybliżone; kolejność według średniego podobieństwa słów.
  perform set_config('pg_trgm.word_similarity_threshold', '0.45', true);
  return query execute format($q$
    select e.id, ((%2$s) / %3$s)::real from entity e where %1$L <%% e.name_norm$q$,
    coreq, fuzzy, cardinality(core));
end;
$$;

revoke all on function public.web_text_hits(text) from public, anon, authenticated;

-- Filtr wyszukiwarki: tekst przez web_text_hits, reszta warunków bez zmian.
create or replace function public.web_filter(p jsonb)
returns setof etl.web_entity
language sql
stable
security definer
set search_path = public
as $$
with prm as (
  select btrim(coalesce(p->>'q', '')) <> '' as hasq,
         nullif(p->>'pkd', '') as pkd,
         case when jsonb_typeof(p->'status') = 'array' and jsonb_array_length(p->'status') > 0
              then array(select jsonb_array_elements_text(p->'status')) end as st,
         case when jsonb_typeof(p->'form') = 'array' and jsonb_array_length(p->'form') > 0
              then array(select jsonb_array_elements_text(p->'form')) end as fm
)
select w.*
from etl.web_entity w, prm
where (not prm.hasq or w.id in (select h.id from public.web_text_hits(p->>'q') h))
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

-- Wyszukiwarka: kolejność „trafność” według web_text_hits (wcześniej: nazwa od początku, potem długość nazwy).
create or replace function public.web_query(p jsonb)
returns json
language sql
stable
security definer
set search_path = public
as $$
with
f as materialized (select * from public.web_filter(p)),
prm as (
  select btrim(coalesce(p->>'q', '')) <> '' as hasq,
         coalesce(nullif(p->>'ord', ''), case when coalesce(p->>'q', '') <> '' then 'relevance' else 'capital' end) as ord,
         least(greatest(coalesce((p->>'lim')::int, 50), 1), 500) as lim,
         least(greatest(coalesce((p->>'off')::int, 0), 0), 100000) as off
),
h as materialized (
  select x.id, max(x.r) as r
  from public.web_text_hits(case when (select hasq and ord = 'relevance' from prm) then p->>'q' end) x
  group by x.id
),
page as (
  select f.id, f.krs, f.board, f.shareholders, f.corp_holders, f.subsidiaries, f.pkd_count, f.has_proxy,
         row_number() over () as rn
  from (
    select f.* from f cross join prm left join h on h.id = f.id
    order by
      case when prm.ord = 'relevance' then h.r end desc nulls last,
      case when prm.ord = 'relevance' then (f.status = 'active')::int end desc nulls last,
      case when prm.ord = 'capital' then f.capital end desc nulls last,
      case when prm.ord = 'capital_asc' then f.capital end asc nulls last,
      case when prm.ord = 'oldest' then f.registered_at end asc nulls last,
      case when prm.ord = 'newest' then f.registered_at end desc nulls last,
      case when prm.ord = 'board' then f.board end desc,
      case when prm.ord = 'shareholders' then f.shareholders end desc,
      case when prm.ord = 'subsidiaries' then f.subsidiaries end desc,
      case when prm.ord = 'relevance' then f.revenue end desc nulls last,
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

-- Podpowiedzi: te same dopasowania; „order” niesie kolejność trafności (rows są posortowane po KRS).
create or replace function public.web_search(q text, woj text default null, status text default null,
                                             pkd text default null, lim integer default 300)
returns json
language plpgsql
volatile
security definer
set search_path = public, extensions
as $$
declare
  result json;
begin
  lim := least(greatest(coalesce(lim, 300), 1), 500);
  with hits as (select h.id, max(h.r) as r from public.web_text_hits(q) h group by h.id),
  agg as (
    select a.id, a.r, w.krs, w.revenue, w.name_norm from hits a join etl.web_entity w on w.id = a.id
    where (web_search.woj is null or w.woj = lower(web_search.woj))
      and (web_search.status is null or w.status = web_search.status)
      and (web_search.pkd is null or case when web_search.pkd ~ '^[A-Z]$' then w.section = web_search.pkd
                                          else w.primary_code like web_search.pkd || '%' end)
  ),
  top as (
    select agg.id, agg.krs, row_number() over (order by agg.r desc, agg.revenue desc nulls last, ltrim(agg.name_norm)) as rn
    from agg order by rn limit lim
  )
  select json_build_object(
    'total', (select count(*) from agg),
    'rows', public.web_company_rows(array(select top.id from top order by top.rn)),
    'order', (select coalesce(json_agg(top.krs order by top.rn), '[]'::json) from top))
  into result;
  return result;
end;
$$;
