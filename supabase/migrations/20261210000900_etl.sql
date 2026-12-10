-- =====================================================================
-- KRS Scaner :: 0900 :: schemat `etl` – surowe dokumenty i stan synchronizacji
-- Niewidoczny dla frontendu (brak grantów dla anon/authenticated).
-- Worker łączy się rolą service_role / bezpośrednim połączeniem Postgres.
-- =====================================================================

-- Każda odpowiedź źródła (odpis KRS JSON, XML sprawozdania, raport BIR...)
-- zapisana raz, deduplikowana po hashu. Duże pliki w Supabase Storage
-- (bucket 'raw'), małe JSON-y inline w payload.
create table etl.raw_document (
  id                 uuid primary key default gen_random_uuid(),
  source             public.data_source not null,
  external_id        text not null,                 -- np. KRS, id dokumentu RDF, NIP
  kind               text not null,                 -- 'odpis_aktualny','odpis_pelny','fs_xml','bir_report','vat_search',...
  fetched_at         timestamptz not null default now(),
  content_sha256     bytea not null,
  content_type       text not null,
  size_bytes         integer not null,
  storage_path       text,                          -- 'raw/rdf/0000012345/2024/....xml'
  payload            jsonb,
  constraint raw_doc_has_body check (storage_path is not null or payload is not null),
  unique (source, kind, external_id, content_sha256)
);
create index raw_doc_lookup on etl.raw_document (source, kind, external_id, fetched_at desc);

alter table public.financial_statement
  add constraint fs_raw_doc_fk foreign key (raw_document_id) references etl.raw_document(id);

-- Stan synchronizacji per podmiot i źródło (harmonogram odświeżeń).
create table etl.sync_state (
  entity_id          uuid not null references public.entity(id) on delete cascade,
  source             public.data_source not null,
  last_attempt_at    timestamptz,
  last_success_at    timestamptz,
  next_due_at        timestamptz not null default now(),
  last_content_sha256 bytea,                        -- brak zmian = brak przetwarzania
  consecutive_errors integer not null default 0,
  last_error         text,
  primary key (entity_id, source)
);
create index sync_state_due on etl.sync_state (source, next_due_at);

-- Rejestr przebiegów jobów (obserwowalność, raport dzienny).
create table etl.run (
  id                 bigint generated always as identity primary key,
  job                text not null,                 -- 'krs.bulletin','rdf.fetch','metrics.compute','pkd.aggregate',...
  started_at         timestamptz not null default now(),
  finished_at        timestamptz,
  status             text not null default 'running' check (status in ('running','ok','partial','failed')),
  stats              jsonb not null default '{}'::jsonb,
  error              text
);

-- Zadania do ręcznej weryfikacji (np. niepewne dopasowanie osoby,
-- nieznany element XSD, sprzeczne dane KRS vs REGON).
create table etl.review_queue (
  id                 bigint generated always as identity primary key,
  kind               text not null,
  entity_id          uuid references public.entity(id) on delete cascade,
  payload            jsonb not null,
  created_at         timestamptz not null default now(),
  resolved_at        timestamptz,
  resolution         text
);
