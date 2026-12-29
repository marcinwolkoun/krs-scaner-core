-- Ostrzeżenia publiczne KNF (worker/src/cli/knf.ts). Tylko wpisy z numerem KRS, bez nazw, osób i treści wpisów.
create table if not exists etl.knf_warning (
  krs text not null check (krs ~ '^\d{10}$'),
  kind text not null,
  started_by text check (started_by in ('knf', 'other')),
  outcome text check (outcome in ('convicted', 'conditional', 'dismissed', 'other')),
  firms integer not null default 1,
  loaded_at timestamptz not null default now()
);
create index if not exists knf_warning_krs on etl.knf_warning (krs);
alter table etl.knf_warning enable row level security;
revoke all on table etl.knf_warning from public;
do $do$
begin
  if exists (select 1 from pg_roles where rolname = 'etl_worker') then
    grant select, insert, delete on etl.knf_warning to etl_worker;
    if not exists (select 1 from pg_policies where schemaname = 'etl' and tablename = 'knf_warning') then
      create policy etl_worker_all on etl.knf_warning to etl_worker using (true) with check (true);
    end if;
  end if;
end $do$;

-- Cała lista (ok. 200 spółek). Gdy lista nie odświeżyła się od 14 dni, zwraca null: wpis mógł zostać usunięty przez KNF.
create or replace function public.web_knf_warnings()
returns json
language sql
stable
security definer
set search_path to 'public'
as $function$
  select case when max(w.loaded_at) > now() - interval '14 days' then json_build_object(
    'as_of', (max(w.loaded_at) at time zone 'Europe/Warsaw')::date,
    'rows', json_agg(json_build_array(w.krs, w.kind, w.started_by, w.outcome, w.firms, e.slug, e.name, e.city, e.status) order by e.name nulls last, w.krs, w.kind)
  ) end
  from etl.knf_warning w left join public.entity e on e.krs = w.krs::bpchar;
$function$;
revoke all on function public.web_knf_warnings() from public, authenticated;
grant execute on function public.web_knf_warnings() to anon, service_role;
