-- Sprawdzanie listy kontrahentów (KRS / NIP / REGON) i kanał RSS dla obserwowanych spółek.
-- (Wersja web_recent_changes z filtrem krs, wgrana na chwilę 25.12, była za wolna; przywrócona poniżej bez zmian.)
-- Bez nowych tabel i indeksów: korzysta z unikalnych indeksów entity_krs_key, entity_nip_key, entity_regon_key.

-- Numery (same cyfry, do 100 sztuk) -> KRS spółki z bazy. Zwraca [[numer, krs], ...] tylko dla trafień.
create or replace function public.web_lookup_ids(ids text[])
returns json
language sql stable security definer set search_path = public as $$
  with inp as (
    select distinct d from (
      select regexp_replace(x, '[^0-9]', '', 'g') as d from unnest(ids[1:100]) x
    ) s where length(d) between 1 and 14
  )
  select coalesce(json_agg(json_build_array(inp.d, e.krs)), '[]'::json)
  from inp
  join lateral (
    select e.krs from entity e
    where e.krs is not null
      and (e.krs = lpad(inp.d, 10, '0')::bpchar and length(inp.d) <= 10
        or e.nip = inp.d::bpchar
        or e.regon = inp.d)
    limit 1
  ) e on true;
$$;
revoke execute on function public.web_lookup_ids(text[]) from public;
grant execute on function public.web_lookup_ids(text[]) to anon, service_role;

-- Kanał RSS listy obserwowanych: ostatnie wpisy KRS wskazanych spółek (do 30), ten sam kształt co web_recent_changes.
create or replace function public.web_watch_changes(krs text[])
returns json
language sql stable security definer set search_path = public as $$
  with e as (
    select e.id, e.krs from entity e
    where e.krs = any(array(select lpad(regexp_replace(x, '[^0-9]', '', 'g'), 10, '0')::bpchar from unnest(web_watch_changes.krs[1:30]) x))
  ),
  hits as (
    select e.krs, k.entry_no, k.entry_date, k.case_signature
    from e join krs_entry k on k.entity_id = e.id
    where k.entry_date <= current_date
    order by k.entry_date desc, k.id desc
    limit 100
  )
  select json_build_object('more', false,
    'rows', coalesce((select json_agg(json_build_array(krs, entry_no, entry_date, case_signature) order by entry_date desc) from hits), '[]'::json));
$$;
revoke execute on function public.web_watch_changes(text[]) from public;
grant execute on function public.web_watch_changes(text[]) to anon, service_role;
create or replace function public.web_recent_changes(p jsonb)
returns json
language sql stable security definer set search_path = public as $$
with f as (
  select nullif(p->>'woj', '') as woj,
         nullif(p->>'pkd', '') as pkd,
         coalesce(nullif(p->>'kind', ''), 'all') as kind,
         least(greatest(coalesce((p->>'lim')::int, 50), 1), 100) as lim,
         least(greatest(coalesce((p->>'off')::int, 0), 0), 5000) as off
),
hits as (
  select w.krs, k.entry_no, k.entry_date, k.case_signature
  from public.krs_entry k
  join etl.web_entity w on w.id = k.entity_id
  cross join f
  where k.entry_date <= current_date
    and (f.woj is null or w.woj = lower(f.woj))
    and (f.pkd is null or case when f.pkd ~ '^[A-Z]$' then w.section = f.pkd else w.primary_code like f.pkd || '%' end)
    and (f.kind = 'all'
      or (f.kind = 'new' and k.entry_no = 1)
      or (f.kind = 'rdf' and k.entry_no > 1 and k.case_signature like 'RDF/%')
      or (f.kind = 'court' and k.entry_no > 1 and coalesce(k.case_signature, '') not like 'RDF/%'))
  order by k.entry_date desc, k.id desc
  limit (select lim + 1 from f) offset (select off from f)
)
select json_build_object(
  'more', (select count(*) from hits) > (select lim from f),
  'rows', coalesce((select json_agg(json_build_array(krs, entry_no, entry_date, case_signature)) from (select * from hits order by entry_date desc limit (select lim from f)) r), '[]'::json)
);
$$;
revoke execute on function public.web_recent_changes(jsonb) from public;
grant execute on function public.web_recent_changes(jsonb) to anon, service_role;
