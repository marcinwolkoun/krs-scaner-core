-- Lżejsze wyszukiwanie po słowach. Dwie zmiany, wyniki bez zmian:
-- 1) dopasowanie miejscowości szło przez całą etl.web_entity (28 MB); teraz przegląda tylko różne
--    pary (województwo, miasto) z istniejącego indeksu web_entity_woj_city,
-- 2) web_query liczyło trafienia dwa razy (filtr i kolejność); teraz raz.
-- Bez nowych indeksów i tabel. Wycofanie: web_text_hits z 20261226000100, web_filter z 20261226000400,
-- web_query z 20261225000100_web_search_quality.sql.

-- Miejscowości, których nazwa (bez polskich znaków) zaczyna się od podanego tekstu.
create or replace function public.web_city_prefix(prefix text)
returns table(woj text, city text)
language sql
stable security definer
set search_path to 'public'
as $function$
with recursive k as (
  (select w.woj, w.city from etl.web_entity w where w.woj is not null and w.city is not null order by w.woj, w.city limit 1)
  union all
  select n.woj, n.city from k cross join lateral (
    select w.woj, w.city from etl.web_entity w
    where (w.woj, w.city) > (k.woj, k.city) and w.city is not null
    order by w.woj, w.city limit 1) n
)
select k.woj, k.city from k
where translate(lower(k.city), 'ąćęłńóśźż-.,/()''"', 'acelnoszz        ') like prefix || '%';
$function$;

create or replace function public.web_text_hits(q text)
 returns table(id uuid, r real)
 language plpgsql
 security definer
 set search_path to 'public', 'extensions'
as $function$
declare
  raw text := btrim(coalesce(q, ''));
  numraw text := regexp_replace(raw, '^(krs|nip|regon|pl)[\s:.#-]*', '', 'i');
  digits text := regexp_replace(numraw, '[^0-9]', '', 'g');
  numq boolean := length(digits) >= 3 and numraw ~ '^(pl)?[0-9\s./-]+$';
  nq text := btrim(regexp_replace(coalesce(public.normalize_text(raw), ''), '\s+', ' ', 'g'));
  stop text[] := array['sp','spolka','spolki','z','o','oo','zoo','s','a','sa','k','sk','spk','ska','j','sj','spj','sc','p','pa',
                       'ograniczona','odpowiedzialnoscia','akcyjna','komandytowa','komandytowo','jawna','cywilna','partnerska'];
  -- forma prawna i dopiski na końcu nazwy podmiotu (do porównania rdzenia nazwy)
  tail text := '( (sp|spolka|spolki|z|o|oo|zoo|s|a|sa|k|sk|spk|ska|j|sj|spj|sc|p|pa|ograniczona|odpowiedzialnoscia|akcyjna|komandytowa|komandytowo|jawna|cywilna|partnerska|w|likwidacji|upadlosci|organizacji))+$';
  nn text := $x$regexp_replace(btrim(e.name_norm), '\s+', ' ', 'g')$x$;
  core text[];
  coreq text;
  name_all text;
  name_any text;
  mixed text;
  words text;
  fuzzy text;
  bonus text;
  sql text;
  n bigint;
begin
  if numq then
    -- Pełny numer (NIP/KRS 10 cyfr, REGON 9 lub 14): dokładne trafienie z indeksów unikalnych.
    -- Bez tego LIKE '%…%' czyta całą tabelę i na zimno przekracza limit 3 s roli anon.
    if length(digits) in (9, 10, 14) then
      return query
        select e.id, 3::real from entity e
        where (length(digits) <= 10 and e.krs = lpad(digits, 10, '0')) or e.nip = digits or e.regon = digits;
      if found then return; end if;
    end if;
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
         -- 0,3 za słowo od początku wyrazu, +0,2 gdy to całe słowo
         string_agg(format('case when (%1$L || %3$s || %1$L) like %2$L then 0.5 when (%1$L || %3$s) like %4$L then 0.3 else 0 end',
                           ' ', '% ' || t || ' %', nn, '% ' || t || '%'), ' + '),
         string_agg(format('word_similarity(%L, e.name_norm)', t), ' + ')
    into name_all, name_any, mixed, words, fuzzy
    from unnest(core) t;

  -- identyczny rdzeń nazwy (bez formy prawnej): +2; nazwa zaczyna się od zapytania: +1
  bonus := format('case when regexp_replace(%1$s, %2$L, %4$L) = %3$L then 2 else 0 end + case when %1$s like %5$L then 1 else 0 end',
                  nn, tail, coreq, '', coreq || '%');

  sql := format($q$
    select e.id, (2 + %4$s + %5$s + similarity(e.name_norm, %2$L))::real
    from entity e where %3$s
    union all
    select w.id, 0.5::real from public.web_city_prefix(%2$L) c
    join etl.web_entity w on w.woj = c.woj and w.city = c.city$q$,
    coreq || '%', coreq, name_all, bonus, words);
  if cardinality(core) >= 2 then
    sql := sql || format($q$
      union all
      select e.id, (1 + %3$s + similarity(e.name_norm, %4$L))::real
      from entity e join etl.web_entity w on w.id = e.id
      where (%1$s) and %2$s$q$, name_any, mixed, words, coreq);
  end if;

  return query execute sql;
  get diagnostics n = row_count;
  if n > 0 or length(coreq) < 4 then return; end if;

  perform set_config('pg_trgm.word_similarity_threshold', '0.45', true);
  return query execute format($q$
    select e.id, ((%2$s) / %3$s)::real from entity e where %1$L <%% e.name_norm$q$,
    coreq, fuzzy, cardinality(core));
end;
$function$;

create or replace function public.web_filter(p jsonb, ids uuid[])
returns setof etl.web_entity
language plpgsql
stable security definer
set search_path to 'public'
as $function$
begin
  return query execute $q$
select w.*
from etl.web_entity w
where ($2 is null or w.id = any($2))
  and (nullif($1->>'pkd', '') is null
       or case when $1->>'pkd' ~ '^[A-Z]$' then w.section = $1->>'pkd' else w.primary_code like ($1->>'pkd') || '%' end)
  and (nullif($1->>'woj', '') is null or w.woj = lower($1->>'woj'))
  and (nullif($1->>'city', '') is null or w.city = upper($1->>'city'))
  and (nullif(btrim($1->>'addr'), '') is null or w.id in (select a.id from public.web_address_hits($1->>'addr') a))
  and (case when jsonb_typeof($1->'status') = 'array' then jsonb_array_length($1->'status') > 0 else false end is not true
       or w.status = any(array(select jsonb_array_elements_text($1->'status'))))
  and (case when jsonb_typeof($1->'form') = 'array' then jsonb_array_length($1->'form') > 0 else false end is not true
       or w.legal_form = any(array(select jsonb_array_elements_text($1->'form'))))
  and ($1->>'cap_min' is null or w.capital >= ($1->>'cap_min')::numeric)
  and ($1->>'cap_max' is null or w.capital <= ($1->>'cap_max')::numeric)
  and ($1->>'reg_from' is null or w.registered_at >= make_date(($1->>'reg_from')::int, 1, 1))
  and ($1->>'reg_to' is null or w.registered_at < make_date(($1->>'reg_to')::int + 1, 1, 1))
  and ($1->>'board_min' is null or w.board >= ($1->>'board_min')::int)
  and ($1->>'board_max' is null or w.board <= ($1->>'board_max')::int)
  and (case $1->>'grp'
         when 'any' then w.corp_holders > 0 or w.subsidiaries > 0
         when 'parent' then w.subsidiaries > 0
         when 'sub' then w.corp_holders > 0
         when 'none' then w.corp_holders = 0 and w.subsidiaries = 0
         else true end)
  and (coalesce(($1->>'proxy')::boolean, false) = false or w.has_proxy)
  and ($1->>'rev_min' is null or w.revenue >= ($1->>'rev_min')::numeric)
  and ($1->>'rev_max' is null or w.revenue <= ($1->>'rev_max')::numeric)
  $q$ using p, ids;
end;
$function$;

-- dotychczasowa postać (web_segments i inne): samo policzy trafienia, gdy podano q
create or replace function public.web_filter(p jsonb)
returns setof etl.web_entity
language sql
stable security definer
set search_path to 'public'
as $function$
  select * from public.web_filter(p, case when btrim(coalesce(p->>'q', '')) <> ''
    then array(select h.id from public.web_text_hits(p->>'q') h) end);
$function$;

create or replace function public.web_query(p jsonb)
returns json
language sql
stable
security definer
set search_path = public
as $$
with
prm as (
  select btrim(coalesce(p->>'q', '')) <> '' as hasq,
         coalesce(nullif(p->>'ord', ''), case when coalesce(p->>'q', '') <> '' then 'relevance' else 'capital' end) as ord,
         least(greatest(coalesce((p->>'lim')::int, 50), 1), 500) as lim,
         least(greatest(coalesce((p->>'off')::int, 0), 0), 100000) as off
),
-- trafienia liczone raz: służą i do filtra, i do kolejności
h as materialized (
  select x.id, max(x.r) as r
  from public.web_text_hits(case when (select hasq from prm) then p->>'q' end) x
  group by x.id
),
f as materialized (
  select * from public.web_filter(p, case when (select hasq from prm) then array(select id from h) end)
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

revoke all on function public.web_city_prefix(text) from public, anon, authenticated;
revoke all on function public.web_filter(jsonb, uuid[]) from public, anon, authenticated;
