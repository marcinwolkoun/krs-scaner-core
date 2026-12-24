-- Monitor zmian: najnowsze wpisy do KRS spółek z bazy (rejestracje, postanowienia sądu, wpisy systemowe RDF).
-- Rodzaj wpisu z numeru i sygnatury: nr 1 = rejestracja, „RDF/” = złożone dokumenty finansowe, reszta = zmiana danych.
-- Szczegóły zmiany strona pobiera na żądanie z API KRS (odpis pełny), więc nic więcej nie trzeba trzymać w bazie.
create index if not exists krs_entry_recent_idx on public.krs_entry (entry_date desc, id desc);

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
grant execute on function public.web_recent_changes(jsonb) to anon, authenticated, service_role;
