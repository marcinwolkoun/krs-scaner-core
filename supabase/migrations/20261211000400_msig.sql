-- =====================================================================
-- KRS Scaner :: 1211-0400 :: Monitor Sądowy i Gospodarczy (MSiG)
-- Ministerstwo Sprawiedliwości udostępnia bezpłatnie archiwum MSiG
-- (wyszukiwarka-msig.ms.gov.pl, numery od 1996). Do ok. 29.11.2025
-- (Dz.U. 2025 poz. 1556) ogłaszano w nim wpisy KRS z pełnymi imionami,
-- nazwiskami i PESEL. Worker zapisuje z nich zdarzenia osób (powołanie,
-- wykreślenie) i używa ich do ujawniania osób zanonimizowanych w API KRS.
-- PESEL nie jest zapisywany: tylko HMAC (jak w public.person).
-- =====================================================================

alter type public.data_source add value if not exists 'msig';

-- Pobrane numery MSiG (sam PDF w Storage, prywatny bucket, bo zawiera PESEL)
create table etl.msig_issue (
  source_id     integer primary key,          -- id pliku w API MSiG
  issue_no      text not null,                -- '1/2025'
  issue_date    date not null,
  storage_path  text,
  sha256        bytea,
  parsed_at     timestamptz,
  entries       integer,                      -- liczba pozycji wpisów KRS
  person_events integer,
  parse_warnings jsonb not null default '[]'::jsonb,
  created_at    timestamptz not null default now()
);
create index msig_issue_date on etl.msig_issue (issue_date);

-- Zdarzenia osób z wpisów KRS ogłoszonych w MSiG
create table etl.msig_person_event (
  id            bigint generated always as identity primary key,
  issue_id      integer not null references etl.msig_issue(source_id) on delete cascade,
  position      integer not null,             -- 'Poz.' w numerze
  krs           char(10) not null,
  entry_no      integer,                      -- numer wpisu w KRS
  entry_date    date,
  op            text not null check (op in ('add','remove')),
  role          public.relation_role not null,
  function_title text,
  first_name    text not null,
  second_names  text,
  last_name     text not null,
  last_name_alt text,                         -- wariant nazwiska przy niejednoznacznym przeniesieniu wiersza
  pesel_hmac    bytea,
  pesel_first_digit smallint,                 -- do porównania z maską API KRS
  person_id     uuid references public.person(id) on delete set null,
  revealed_at   timestamptz,
  unique nulls not distinct (issue_id, position, op, role, last_name, first_name, pesel_hmac)
);
create index msig_event_krs on etl.msig_person_event (krs, entry_date);
create index msig_event_pesel on etl.msig_person_event (pesel_hmac) where pesel_hmac is not null;

-- Usuwanie danych osobowych obejmuje też zdarzenia z MSiG
create or replace function etl.purge_person_data(only_person uuid default null)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, etl as $$
declare
  n_persons int; n_docs int; n_events int := 0; kept text[];
begin
  if only_person is not null then
    delete from etl.msig_person_event e
     where e.person_id = only_person
        or e.pesel_hmac = (select p.pesel_hmac from public.person p where p.id = only_person);
    get diagnostics n_events = row_count;
  end if;

  delete from public.person_merge m
   where m.into_id in (select id from public.person
                       where data_origin = 'registry' and (only_person is null or id = only_person));
  delete from public.person
   where data_origin = 'registry' and (only_person is null or id = only_person);
  get diagnostics n_persons = row_count;

  if only_person is not null then
    return jsonb_build_object('persons', n_persons, 'msig_events', n_events, 'documents', 0, 'storage_to_scrub', '[]'::jsonb);
  end if;

  delete from etl.msig_person_event;
  get diagnostics n_events = row_count;

  select coalesce(array_agg(d.storage_path) filter (where d.storage_path is not null), '{}')
    into kept
    from etl.raw_document d
   where d.contains_pii
     and exists (select 1 from public.financial_statement fs where fs.raw_document_id = d.id);
  select kept || coalesce(array_agg(i.storage_path) filter (where i.storage_path is not null), '{}')
    into kept from etl.msig_issue i;

  delete from etl.raw_document d
   where d.contains_pii
     and not exists (select 1 from public.financial_statement fs where fs.raw_document_id = d.id);
  get diagnostics n_docs = row_count;

  return jsonb_build_object('persons', n_persons, 'msig_events', n_events, 'documents', n_docs,
                            'storage_to_scrub', to_jsonb(kept));
end $$;
revoke execute on function etl.purge_person_data(uuid) from public;
