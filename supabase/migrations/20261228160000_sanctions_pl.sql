-- Polska lista sankcyjna MSWiA (worker/src/cli/sankcje.ts). Tylko spółki po pełnym numerze KRS albo NIP, bez nazw, osób i uzasadnień.
create table if not exists etl.sanction_pl (
  key text primary key,
  krs text check (krs ~ '^\d{10}$'),
  nip text check (nip ~ '^\d{10}$'),
  listed_on date not null,
  source_updated_on date,
  loaded_at timestamptz not null default now(),
  check (num_nonnulls(krs, nip) = 1)
);
alter table etl.sanction_pl enable row level security;
revoke all on table etl.sanction_pl from public;
do $do$
begin
  if exists (select 1 from pg_roles where rolname = 'etl_worker') then
    grant select, insert, update on etl.sanction_pl to etl_worker;
    if not exists (select 1 from pg_policies where schemaname = 'etl' and tablename = 'sanction_pl') then
      create policy etl_worker_all on etl.sanction_pl to etl_worker using (true) with check (true);
    end if;
  end if;
end $do$;

-- Obecne wpisy, czyli wiersze z ostatniego wczytania. Bez odświeżenia od 7 dni zwraca null: brak listy to nie to samo co brak wpisu.
create or replace function public.web_sanctions_pl()
returns json
language sql
stable
security definer
set search_path to 'public'
as $function$
  with last as (select max(loaded_at) as at from etl.sanction_pl)
  select case when max(last.at) > now() - interval '7 days' then json_build_object(
    'as_of', (max(last.at) at time zone 'Europe/Warsaw')::date,
    'updated_on', max(s.source_updated_on),
    'rows', json_agg(json_build_array(coalesce(s.krs, e.krs::text), s.nip, s.listed_on, e.slug, e.name, e.city, e.status) order by e.name nulls last, s.key)
  ) end
  from last
  join etl.sanction_pl s on s.loaded_at = last.at
  left join public.entity e on (s.krs is not null and e.krs = s.krs::bpchar) or (s.nip is not null and e.nip = s.nip::bpchar);
$function$;
revoke all on function public.web_sanctions_pl() from public, authenticated;
grant execute on function public.web_sanctions_pl() to anon, service_role;
