-- Mapa spółek i filtr powiatu.
-- 1) web_filter przyjmuje listę miejscowości p.cities (tablica nazw). Strona zamienia powiat na listę
--    miejscowości z Państwowego Rejestru Nazw Geograficznych (PRNG), więc baza nie potrzebuje nowej kolumny
--    ani tabeli. Pusta tablica = brak trafień (powiat bez spółek), brak klucza = bez filtra.
--    Warunek woj + city = any(...) korzysta z indeksu web_entity_woj_city.
-- 2) web_city_counts(p): liczba spółek w każdej miejscowości dla tych samych filtrów co wyszukiwarka
--    (mapa z filtrem branży, statusu, formy). Bez filtrów strona bierze liczby z web_meta_core.
-- Wycofanie: web_filter(jsonb, uuid[]) z 20261226000600_web_search_lighter.sql; drop function web_city_counts(jsonb).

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
  and (jsonb_typeof($1->'cities') is distinct from 'array'
       or w.city = any(array(select upper(jsonb_array_elements_text($1->'cities')))))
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

create or replace function public.web_city_counts(p jsonb)
returns json
language plpgsql
stable security definer
set search_path to 'public'
as $function$
declare out json;
begin
  select coalesce(json_agg(json_build_array(x.woj, x.city, x.n)), '[]'::json) into out
  from (select f.woj, f.city, count(*) as n from public.web_filter(p) f
        where f.city is not null and f.woj is not null group by 1, 2) x;
  return out;
end;
$function$;

revoke all on function public.web_filter(jsonb, uuid[]) from public, anon, authenticated;
revoke all on function public.web_city_counts(jsonb) from public, anon, authenticated;
grant execute on function public.web_city_counts(jsonb) to anon, service_role;
