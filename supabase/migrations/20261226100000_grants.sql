-- Dotacje unijne: nabory wniosków (ogólnopolskie, 16 województw, Interreg) i dotacje przyznane spółkom z bazy.
-- Źródła (MFiPR, funduszeeuropejskie.gov.pl): miesięczne zestawienia naborów XLSX i „Lista projektów … 2021–2027” (CSV).
-- Ładuje worker: npm run grants (workflow dotacje.yml, 2 razy dziennie).
-- Projekty zapisujemy tylko dla beneficjentów jednoznacznie dopasowanych po nazwie do spółki z bazy (bez osób fizycznych).
-- Nowe tabele, bez zmian w istniejących; brak klucza obcego do public.entity, żeby nie blokować ładowania KRS.
-- Wycofanie: usunąć funkcje public.web_grant_calls, public.web_company_grants i tabele etl.grant_call, etl.grant_project, etl.grant_source.

set lock_timeout = '3s';

create table if not exists etl.grant_source (
  kind text primary key,            -- national | regional | interreg | projects
  url text not null,
  published_at timestamptz,
  loaded_at timestamptz not null default now(),
  rows int not null default 0,
  stats jsonb not null default '{}'
);

create table if not exists etl.grant_call (
  id text primary key,              -- skrót SHA-1 z programu, działania, tytułu, dat, instytucji i linku
  scope text not null check (scope in ('national', 'regional', 'interreg')),
  voivodeship text,                 -- tylko scope = regional, małe litery (np. 'mazowieckie')
  program text,
  action_no text,
  title text not null,
  area text,
  mode text,                        -- konkurencyjny | niekonkurencyjny
  starts_on date,
  ends_on date,
  date_note text,                   -- termin opisowy, gdy w zestawieniu nie ma daty
  institution text,
  budget_pln numeric,
  url text,
  url_note text,
  for_business boolean,
  target text,
  notes text,
  is_new boolean not null default false,
  source_file text not null,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now()
);
create index if not exists grant_call_scope on etl.grant_call (scope, voivodeship);

create table if not exists etl.grant_project (
  contract_no text not null,
  entity_id uuid not null,
  title text not null,
  program text,
  fund text,
  priority text,
  measure text,
  total_value numeric,
  eu_amount numeric,
  eu_rate numeric,
  voivodeships text[] not null default '{}',
  starts_on date,
  ends_on date,
  period text not null default '2021-2027',
  last_seen timestamptz not null default now(),
  primary key (contract_no, entity_id)
);
create index if not exists grant_project_entity on etl.grant_project (entity_id);

-- uprawnienia etl_worker do nowych tabel nadają domyślne przywileje schematu etl (20261213000300_etl_worker_role.sql)

-- Nabory dla strony /dotacje: trwające i planowane (oraz zakończone w ostatnich 30 dniach), z bieżących zestawień.
create or replace function public.web_grant_calls()
returns json
language plpgsql stable security definer
set search_path to 'public'
as $function$
declare
  res json;
begin
  select json_build_object(
    'sources', coalesce((select json_object_agg(s.kind, json_build_object('url', s.url, 'published', s.published_at, 'loaded', s.loaded_at))
                         from etl.grant_source s where s.kind <> 'projects'), '{}'::json),
    'items', coalesce((select json_agg(json_build_array(c.id, c.scope, c.voivodeship, c.program, c.action_no, c.title, c.area, c.mode,
                         c.starts_on, c.ends_on, c.date_note, c.institution, c.budget_pln, c.url, c.url_note, c.for_business, c.target,
                         c.is_new, c.first_seen::date)
                         order by c.ends_on nulls last, c.title)
                       from etl.grant_call c
                       where c.ends_on is null or c.ends_on >= current_date - 30), '[]'::json))
  into res;
  return res;
end
$function$;

-- Dotacje przyznane spółce (lista projektów 2021–2027), najwyżej 200 największych.
create or replace function public.web_company_grants(p_krs text)
returns json
language plpgsql stable security definer
set search_path to 'public'
as $function$
declare
  res json;
  eid uuid;
begin
  if p_krs !~ '^\d{1,10}$' then return null; end if;
  select id into eid from entity where krs = lpad(p_krs, 10, '0');
  if eid is null then return null; end if;
  select json_build_object(
    'source', (select json_build_object('url', s.url, 'published', s.published_at) from etl.grant_source s where s.kind = 'projects'),
    'total', count(*), 'eu', coalesce(sum(g.eu_amount), 0), 'value', coalesce(sum(g.total_value), 0),
    'items', coalesce(json_agg(json_build_array(g.contract_no, g.title, g.program, g.measure, g.total_value, g.eu_amount, g.eu_rate,
               g.voivodeships, g.starts_on, g.ends_on, g.period) order by g.eu_amount desc nulls last) filter (where g.rn <= 200), '[]'::json))
  into res
  from (select p.*, row_number() over (order by p.eu_amount desc nulls last) as rn from etl.grant_project p where p.entity_id = eid) g;
  return res;
end
$function$;

revoke all on function public.web_grant_calls() from public;
revoke all on function public.web_company_grants(text) from public;
grant execute on function public.web_grant_calls() to anon;
grant execute on function public.web_company_grants(text) to anon;
