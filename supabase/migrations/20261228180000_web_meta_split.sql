-- web_meta_core rosło razem z bazą: 27.12 ma 1,4 MB, z czego ponad połowa to lista 20,6 tys. miejscowości.
-- Każdy nowy isolate strony pobierał ją i przeliczał (ok. 30–40 ms procesora), choć większość stron miejscowości nie używa.
-- Dzielimy na trzy gotowe części, liczone przy zapisie web_meta_cache:
--   web_meta_base()   – wszystko poza miejscowościami, za to z sumami województw (wojs),
--   web_meta_places() – miejscowości z co najmniej 5 spółkami (podpowiedzi w wyszukiwarce),
--   web_meta_cities() – pełna lista (mapa, regiony, położenie, mapa witryny).
-- web_meta_core zostaje dla wdrożonej wersji strony.

create or replace function etl.web_meta_part(m json, part text) returns json
language sql immutable set search_path = public as $$
  select case part
    when 'cities' then coalesce(m -> 'cities', '[]'::json)
    when 'places' then (select coalesce(json_agg(c order by (c ->> 2)::int desc), '[]'::json)
                        from json_array_elements(m -> 'cities') c where (c ->> 2)::int >= 5 and c ->> 1 <> '')
    when 'base' then ((m::jsonb - 'cities') || jsonb_build_object('wojs', (
                        select coalesce(jsonb_agg(jsonb_build_array(x.woj, x.n, x.rev) order by x.n desc), '[]'::jsonb)
                        from (select c ->> 0 as woj, sum((c ->> 2)::int) as n, sum(coalesce((c ->> 3)::numeric, 0)) as rev
                              from json_array_elements(m -> 'cities') c where c ->> 0 <> '' group by 1) x)))::json
  end;
$$;

alter table etl.web_meta_cache add column if not exists base json;
alter table etl.web_meta_cache add column if not exists places json;
alter table etl.web_meta_cache add column if not exists cities json;

create or replace function etl.web_meta_cache_parts() returns trigger
language plpgsql set search_path = public as $$
begin
  new.base := etl.web_meta_part(new.data, 'base');
  new.places := etl.web_meta_part(new.data, 'places');
  new.cities := etl.web_meta_part(new.data, 'cities');
  return new;
end;
$$;
create or replace trigger web_meta_cache_parts before insert or update on etl.web_meta_cache
  for each row execute function etl.web_meta_cache_parts();
update etl.web_meta_cache set built_at = built_at where id = 1;

create or replace function public.web_meta_base() returns json
language sql stable security definer set search_path = public as $$
  select coalesce((select base from etl.web_meta_cache where id = 1), etl.web_meta_part(public.web_meta(), 'base'));
$$;
create or replace function public.web_meta_places() returns json
language sql stable security definer set search_path = public as $$
  select coalesce((select places from etl.web_meta_cache where id = 1), etl.web_meta_part(public.web_meta(), 'places'));
$$;
create or replace function public.web_meta_cities() returns json
language sql stable security definer set search_path = public as $$
  select coalesce((select cities from etl.web_meta_cache where id = 1), etl.web_meta_part(public.web_meta(), 'cities'));
$$;

revoke all on function etl.web_meta_part(json, text), etl.web_meta_cache_parts() from public;
revoke all on function public.web_meta_base(), public.web_meta_places(), public.web_meta_cities() from public, anon, authenticated;
grant execute on function public.web_meta_base(), public.web_meta_places(), public.web_meta_cities() to anon, service_role;
