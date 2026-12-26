-- web_filter i web_list: te same warunki, ale planowane z konkretnymi wartościami (EXECUTE ... USING).
-- Przedtem plan był ogólny ("parametr pusty albo kolumna = ..."), więc każde zapytanie czytało całą
-- etl.web_entity (28 MB). Gdy strony nie było w pamięci bazy, przekraczało to limit 3 s dla anon
-- i dawało błąd 500. Teraz baza korzysta z indeksów (woj, city) i (primary_code). Bez nowych indeksów.

create or replace function public.web_filter(p jsonb)
returns setof etl.web_entity
language plpgsql
stable security definer
set search_path to 'public'
as $function$
begin
  return query execute $q$
select w.*
from etl.web_entity w
where (btrim(coalesce($1->>'q', '')) = '' or w.id in (select h.id from public.web_text_hits($1->>'q') h))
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
  $q$ using p;
end;
$function$;

create or replace function public.web_list(
  woj text default null, city text default null, pkd text default null,
  has_fin boolean default false, active_only boolean default false,
  ord text default 'revenue', lim integer default 300)
returns json
language plpgsql
stable security definer
set search_path to 'public'
as $function$
declare res json;
begin
  execute $q$
with
f as materialized (
  select w.id, w.section, w.capital, w.registered_at, w.revenue, w.name_norm from etl.web_entity w
  where ($1 is null or w.woj = lower($1))
    and ($2 is null or w.city = upper($2))
    and ($3 is null or (case when $3 ~ '^[A-Z]$' then w.section = $3 else w.primary_code like $3 || '%' end))
    and (not $5 or w.status <> 'deregistered')
    and (not $4 or w.has_fin)
    and ($6 <> 'capital' or coalesce(w.capital, 0) > 0)
    and ($6 not in ('oldest', 'newest') or w.registered_at is not null)
)
select json_build_object(
  'total', (select count(*) from f),
  'sections', (select coalesce(json_agg(json_build_array(section, n) order by n desc), '[]'::json)
               from (select section, count(*) as n from f where section is not null group by section) s),
  'rows', public.web_company_rows(array(
     select id from f
     order by case when $6 = 'capital' then capital end desc nulls last,
              case when $6 = 'oldest' then registered_at end asc nulls last,
              case when $6 = 'newest' then registered_at end desc nulls last,
              case when $6 = 'revenue' then revenue end desc nulls last,
              ltrim(name_norm)
     limit least(greatest(coalesce($7, 300), 1), 500))))
  $q$ into res using woj, city, pkd, has_fin, active_only, ord, lim;
  return res;
end;
$function$;
