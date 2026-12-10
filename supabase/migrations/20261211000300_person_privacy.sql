-- =====================================================================
-- KRS Scaner :: 1211-0300 :: Dane osobowe: źródła, widoczność, usuwanie
-- Marcin (10.12.2026): zbieramy wszystkie dostępne dane osób, a o ich
-- publikacji zdecyduje opinia prawna (RODO). Dlatego:
--  * każda osoba ma pochodzenie (registry = prawdziwa, mock = fikcyjna z seeda),
--  * frontend widzi osoby wg przełącznika etl.app_setting('person_visibility'):
--      'none'      – żadnych osób,
--      'mock_only' – tylko fikcyjne z seeda (DOMYŚLNIE, do czasu opinii prawnej),
--      'all'       – wszystkie,
--  * skąd wiemy o osobie: public.person_evidence (niewidoczne dla frontendu),
--  * etl.purge_person_data() usuwa prawdziwe dane osób jednym poleceniem.
-- =====================================================================

alter table public.person
  add column data_origin text not null default 'registry' check (data_origin in ('registry','mock'));
create index person_origin on public.person (data_origin);

-- Dowody: które źródło i który dokument podały dane osoby
create table public.person_evidence (
  id               uuid primary key default gen_random_uuid(),
  person_id        uuid not null references public.person(id) on delete cascade,
  source           public.data_source not null,
  kind             text not null,           -- 'krs_api_anon','fs_signature','krs_odpis_pdf','licensed_api'
  entity_id        uuid references public.entity(id) on delete cascade,
  raw_document_id  uuid references etl.raw_document(id) on delete set null,
  observed_on      date,
  detail           jsonb not null default '{}'::jsonb,   -- bez PESEL
  created_at       timestamptz not null default now(),
  unique nulls not distinct (person_id, kind, entity_id, raw_document_id)
);
create index person_evidence_entity on public.person_evidence (entity_id);
alter table public.person_evidence enable row level security;   -- brak polityk = brak dostępu klientów
revoke all on public.person_evidence from anon, authenticated;

-- Aliasy: klucz osoby zanonimizowanej w API KRS (anon|<krs>|<maska>) -> osoba
-- z pełnymi danymi, ustalona z innego źródła (podpis sprawozdania, odpis PDF).
-- Dzięki temu kolejna synchronizacja z API KRS trafia w tę samą osobę.
create table etl.person_alias (
  alias_key  text primary key,
  person_id  uuid not null references public.person(id) on delete cascade,
  reason     text not null,
  created_at timestamptz not null default now()
);

-- Surowe dokumenty z danymi osobowymi (PDF odpisów, sprawozdania z podpisami)
alter table etl.raw_document add column contains_pii boolean not null default false;

-- Ustawienia aplikacji (tylko worker / service_role)
create table etl.app_setting (
  key        text primary key,
  value      text not null,
  updated_at timestamptz not null default now()
);
insert into etl.app_setting (key, value) values ('person_visibility', 'mock_only');

create or replace function public.person_visibility() returns text
language sql stable security definer set search_path = pg_catalog as $$
  select coalesce((select value from etl.app_setting where key = 'person_visibility'), 'none');
$$;
grant execute on function public.person_visibility() to anon, authenticated;

create or replace function public.person_is_visible(origin text) returns boolean
language sql stable set search_path = pg_catalog as $$
  select case public.person_visibility()
           when 'all' then true
           when 'mock_only' then origin = 'mock'
           else false end;
$$;
grant execute on function public.person_is_visible(text) to anon, authenticated;

-- Osoby: tylko widoczne
drop policy person_read on public.person;
create policy person_read on public.person for select to anon, authenticated
  using (public.person_is_visible(data_origin));
grant select (data_origin) on public.person to anon, authenticated;

-- Powiązania z osobą: tylko gdy osoba jest widoczna (graf i karta spółki to respektują,
-- bo v_graph_edge, graph_neighborhood i search_all działają z prawami wywołującego)
drop policy relationship_read on public.relationship;
create policy relationship_read on public.relationship for select to anon, authenticated
  using (holder_person_id is null
         or exists (select 1 from public.person p
                    where p.id = holder_person_id and public.person_is_visible(p.data_origin)));

drop policy person_merge_read on public.person_merge;
alter table public.person_merge enable row level security;

-- ---------------------------------------------------------------------
-- Usunięcie prawdziwych danych osób (np. po opinii prawnej albo żądaniu
-- usunięcia). only_person = konkretna osoba (realizacja sprzeciwu / art. 17).
-- Powiązania osób znikają kaskadowo; dokumenty z danymi osobowymi niepowiązane
-- ze sprawozdaniami są usuwane, a powiązane zostają do ręcznego oczyszczenia
-- w Storage (zwracamy ich ścieżki).
-- ---------------------------------------------------------------------
create or replace function etl.purge_person_data(only_person uuid default null)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, etl as $$
declare
  n_persons int; n_docs int; kept text[];
begin
  delete from public.person_merge m
   where m.into_id in (select id from public.person
                       where data_origin = 'registry' and (only_person is null or id = only_person));
  delete from public.person
   where data_origin = 'registry' and (only_person is null or id = only_person);
  get diagnostics n_persons = row_count;

  if only_person is not null then
    return jsonb_build_object('persons', n_persons, 'documents', 0, 'storage_to_scrub', '[]'::jsonb);
  end if;

  select coalesce(array_agg(d.storage_path) filter (where d.storage_path is not null), '{}')
    into kept
    from etl.raw_document d
   where d.contains_pii
     and exists (select 1 from public.financial_statement fs where fs.raw_document_id = d.id);

  delete from etl.raw_document d
   where d.contains_pii
     and not exists (select 1 from public.financial_statement fs where fs.raw_document_id = d.id);
  get diagnostics n_docs = row_count;

  return jsonb_build_object('persons', n_persons, 'documents', n_docs, 'storage_to_scrub', to_jsonb(kept));
end $$;
revoke execute on function etl.purge_person_data(uuid) from public;
