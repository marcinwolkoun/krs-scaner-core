-- Ranking adresów: ile spółek z bazy ma siedzibę pod tym samym adresem.
-- Gotowa tabela (jak etl.web_group), liczona po przebiegu ETL; strona czyta ją przez web_addresses.
create table if not exists etl.web_address (
  city_key text not null,
  street_key text not null,
  building_key text not null,
  -- tylko dla miejscowości bez ulic: ta sama nazwa wsi bywa w kilku gminach
  postal_key text not null,
  street text not null,
  building_no text not null,
  postal_code text not null,
  city text not null,
  woj text not null,
  companies integer not null,
  active integer not null,
  new_12m integer not null,
  units integer not null,
  built_at timestamptz not null default now(),
  primary key (city_key, street_key, building_key, postal_key)
);
create index if not exists web_address_companies on etl.web_address (companies desc);

-- Jeden klucz dla różnych zapisów tej samej ulicy: „HOŻA” = „UL. HOŻA”, „AL. ALEJE JEROZOLIMSKIE” = „ALEJE JEROZOLIMSKIE”.
-- „PL. WOLNOŚCI” i „UL. WOLNOŚCI” zostają osobno. Sama kreska znaczy brak ulicy.
create or replace function etl.street_key(street text)
returns text
language sql
immutable parallel safe cost 2000 -- kosztowna: planista ma ją liczyć po tańszych warunkach
as $function$
  select case when s !~ '[[:alnum:]]' then '' else
    regexp_replace(regexp_replace(regexp_replace(regexp_replace(s,
      '^((ulica|ul)(\.\s*|\s+))+', ''),
      '^((aleja|aleje|al)(\.\s*|\s+))+', 'al. '),
      '^((plac|pl)(\.\s*|\s+))+', 'pl. '),
      '^((osiedle|os)(\.\s*|\s+))+', 'os. ') end
  from (select btrim(regexp_replace(lower(translate(coalesce(street, ''), '"„”''', '')), '\s+', ' ', 'g')) as s) x;
$function$;

create or replace function public.refresh_web_addresses(min_companies integer default 5)
returns integer
language plpgsql
security definer
set search_path to 'public'
set work_mem to '64MB'
as $function$
declare
  n integer;
begin
  insert into etl.web_address as w
  select city_key, street_key, building_key, postal_key,
         case when street_key = '' then '' else mode() within group (order by btrim(street)) end,
         mode() within group (order by btrim(building_no)),
         coalesce(mode() within group (order by postal_code), ''),
         mode() within group (order by city),
         coalesce(mode() within group (order by lower(voivodeship)), ''),
         count(*),
         count(*) filter (where status::text = 'active'),
         count(*) filter (where registered_at >= current_date - interval '12 months'),
         count(distinct lower(nullif(btrim(unit_no), ''))),
         now()
  from (
    select e.*,
           lower(btrim(e.city)) as city_key,
           etl.street_key(e.street) as street_key,
           regexp_replace(lower(e.building_no), '\s+', '', 'g') as building_key,
           case when etl.street_key(e.street) = '' then coalesce(e.postal_code, '') else '' end as postal_key
    from public.entity e
    where e.krs is not null
      and btrim(coalesce(e.city, '')) <> ''
      and e.building_no ~ '[[:alnum:]]'
  ) a
  group by city_key, street_key, building_key, postal_key
  having count(*) >= greatest(coalesce(min_companies, 5), 2)
  on conflict (city_key, street_key, building_key, postal_key) do update set
    street = excluded.street, building_no = excluded.building_no, postal_code = excluded.postal_code, city = excluded.city, woj = excluded.woj,
    companies = excluded.companies, active = excluded.active, new_12m = excluded.new_12m, units = excluded.units, built_at = excluded.built_at;
  get diagnostics n = row_count;
  -- adresy, które spadły poniżej progu: zostają w tabeli jako zero, funkcja web_addresses ich nie pokazuje
  update etl.web_address set companies = 0, active = 0, new_12m = 0, units = 0, built_at = now() where built_at < now() and companies > 0;
  analyze etl.web_address;
  return n;
end;
$function$;

create or replace function public.web_addresses(sort text default 'companies', woj text default null, lim integer default 200)
returns json
language sql
stable
security definer
set search_path to 'public'
as $function$
  with f as (
    select * from etl.web_address a
    where a.companies > 0 and (nullif(web_addresses.woj, '') is null or a.woj = lower(web_addresses.woj))
  ), top as (
    select f.*, row_number() over (
      order by case when web_addresses.sort = 'new' then f.new_12m else f.companies end desc,
               f.companies desc, f.city_key, f.street_key, f.building_key, f.postal_key) as rn
    from f
    where web_addresses.sort is distinct from 'new' or f.new_12m > 0
  )
  select json_build_object(
    'total', (select count(*) from f),
    'companies', (select coalesce(sum(companies), 0) from f),
    'rows', coalesce((select json_agg(json_build_array(street, building_no, postal_code, city, top.woj, companies, active, new_12m, units) order by rn)
                      from top where rn <= least(greatest(coalesce(lim, 200), 1), 500)), '[]'::json));
$function$;

revoke all on table etl.web_address from public;
revoke all on function public.refresh_web_addresses(integer) from public, anon, authenticated;
revoke all on function public.web_addresses(text, text, integer) from public, authenticated;
grant execute on function public.refresh_web_addresses(integer) to service_role;
grant execute on function public.web_addresses(text, text, integer) to anon, service_role;

-- „Pod tym samym adresem” i sygnał wspólnego adresu: ulica przez etl.street_key („HOŻA” = „UL. HOŻA”) i ta sama miejscowość
-- (kod pocztowy bywa wspólny dla kilku wsi bez ulic). Kod pocztowy i numer zawężają wyszukiwanie w indeksie entity_address_idx.
create or replace function public.web_same_address(krs text, lim integer default 12)
returns json
language sql
stable security definer
set search_path to 'public'
as $function$
with me as (
  select e.id, e.postal_code, etl.street_key(e.street) as s, lower(e.building_no) as b,
         regexp_replace(lower(coalesce(e.city, '')), '[^[:alnum:]]', '', 'g') as c
  from public.entity e
  where e.krs = lpad(web_same_address.krs, 10, '0')::bpchar and e.postal_code is not null and e.building_no is not null
),
same as (
  select o.krs, o.share_capital, o.status
  from me join public.entity o
    on o.postal_code = me.postal_code and lower(o.building_no) = me.b
   and regexp_replace(lower(coalesce(o.city, '')), '[^[:alnum:]]', '', 'g') = me.c and etl.street_key(o.street) = me.s
  where o.krs is not null and o.building_no is not null and o.id <> me.id
)
select json_build_object(
  'total', (select count(*) from same),
  'active', (select count(*) from same where status::text = 'active'),
  'krs', coalesce((select json_agg(krs) from (
     select krs from same order by (status::text = 'active') desc, share_capital desc nulls last, krs
     limit least(greatest(coalesce(web_same_address.lim, 12), 1), 50)) t), '[]'::json)
);
$function$;

create or replace function public.web_registry_signals(krs text[])
returns json
language sql
stable security definer
set search_path to 'public'
as $function$
  with me as (
    select distinct on (e.id) e.id, e.krs, e.postal_code, etl.street_key(e.street) s, lower(e.building_no) b,
           regexp_replace(lower(coalesce(e.city, '')), '[^[:alnum:]]', '', 'g') c
    from unnest(web_registry_signals.krs[1:100]) k
    join entity e on e.krs = lpad(regexp_replace(k, '[^0-9]', '', 'g'), 10, '0')::bpchar
  )
  select coalesce(json_agg(json_build_array(me.krs, json_build_object(
    'addr', case when me.postal_code is null or me.b is null then 0 else (
      select count(*) from entity o
      where o.krs is not null and o.postal_code = me.postal_code and o.building_no is not null and lower(o.building_no) = me.b
        and regexp_replace(lower(coalesce(o.city, '')), '[^[:alnum:]]', '', 'g') = me.c and etl.street_key(o.street) = me.s and o.id <> me.id) end,
    'bad', coalesce((
      select json_agg(json_build_object('krs', x.krs, 'name', x.name, 'status', x.status::text, 'rel', x.rel))
      from (
        select h.krs, h.name, h.status, 'holder' rel from relationship r join entity h on h.id = r.holder_entity_id
        where r.target_entity_id = me.id and r.valid_to is null and h.status in ('in_bankruptcy', 'in_liquidation')
        union
        select t.krs, t.name, t.status, 'sub' from relationship r join entity t on t.id = r.target_entity_id
        where r.holder_entity_id = me.id and r.valid_to is null and t.status in ('in_bankruptcy', 'in_liquidation')
        limit 10
      ) x), '[]'::json)
  ))), '[]'::json)
  from me;
$function$;

-- Odświeżanie rankingu po każdym przebiegu ETL. Funkcję podmieniamy w miejscu; brak punktu zaczepienia = błąd, nie cisza.
do $do$
declare d text := pg_get_functiondef('public.refresh_web_meta()'::regprocedure);
begin
  if position('refresh_web_addresses' in d) > 0 then return; end if;
  if position('perform public.refresh_web_groups();' in d) = 0 then raise exception 'refresh_web_meta: brak wywołania refresh_web_groups'; end if;
  execute replace(d, 'perform public.refresh_web_groups();', E'perform public.refresh_web_groups();\n  perform public.refresh_web_addresses();');
end $do$;

select public.refresh_web_addresses();
