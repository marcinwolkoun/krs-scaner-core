-- =====================================================================
-- KRS Scaner :: 0400 :: powiązania osobowo-kapitałowe + historia KRS
-- Jedna tabela krawędzi grafu: posiadacz (osoba XOR podmiot) -> podmiot.
-- Rekurencyjne CTE w 1000_functions.sql chodzą po tej tabeli.
-- =====================================================================

create table public.relationship (
  id                 uuid primary key default gen_random_uuid(),
  target_entity_id   uuid not null references public.entity(id) on delete cascade, -- spółka, w której pełniona jest rola
  holder_person_id   uuid references public.person(id) on delete cascade,
  holder_entity_id   uuid references public.entity(id) on delete cascade,
  role               public.relation_role not null,
  function_title     text,                         -- np. 'WICEPREZES ZARZĄDU'
  -- udziały / akcje (wspólnicy, akcjonariusze)
  shares_count       numeric(20,0),
  shares_value       numeric(20,2),
  ownership_pct      numeric(7,4) check (ownership_pct between 0 and 100),
  voting_pct         numeric(7,4) check (voting_pct between 0 and 100),
  is_sole_shareholder boolean not null default false,
  -- beneficjent rzeczywisty (CRBR)
  bo_control_type    text,                         -- 'direct' | 'indirect' | 'other' (opis z CRBR)
  bo_description     text,
  -- czas obowiązywania (z historii wpisów KRS / zgłoszeń CRBR)
  valid_from         date,
  valid_to           date,                         -- null = stan aktualny
  is_current         boolean generated always as (valid_to is null) stored,
  source             public.data_source not null,
  source_ref         text,                         -- nr wpisu KRS / id zgłoszenia CRBR
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint relationship_holder_xor check (
    (holder_person_id is not null)::int + (holder_entity_id is not null)::int = 1),
  constraint relationship_no_self_loop check (holder_entity_id is distinct from target_entity_id),
  constraint relationship_dates check (valid_to is null or valid_from is null or valid_to >= valid_from)
);
create index rel_target_idx     on public.relationship (target_entity_id, role) where valid_to is null;
create index rel_person_idx     on public.relationship (holder_person_id) where holder_person_id is not null;
create index rel_holder_ent_idx on public.relationship (holder_entity_id) where holder_entity_id is not null;
create index rel_pct_idx        on public.relationship (ownership_pct) where role in ('shareholder','beneficial_owner');
-- ta sama osoba nie może mieć dwóch równoległych aktywnych wpisów tej samej roli w tej samej spółce
create unique index rel_unique_active_person on public.relationship (target_entity_id, holder_person_id, role, source)
  where valid_to is null and holder_person_id is not null;
create unique index rel_unique_active_entity on public.relationship (target_entity_id, holder_entity_id, role, source)
  where valid_to is null and holder_entity_id is not null;

-- Organ reprezentacji (sposób reprezentacji z działu 2 KRS).
create table public.entity_representation (
  entity_id          uuid primary key references public.entity(id) on delete cascade,
  body_name          text,                         -- 'ZARZĄD'
  representation_rule text,                        -- 'Każdy członek zarządu samodzielnie...'
  updated_at         timestamptz not null default now()
);

-- Wpisy KRS (oś czasu na karcie spółki).
create table public.krs_entry (
  id                 bigint generated always as identity primary key,
  entity_id          uuid not null references public.entity(id) on delete cascade,
  entry_no           integer not null,             -- numer wpisu
  entry_date         date not null,
  court              text,                         -- sąd rejestrowy
  case_signature     text,                         -- sygnatura
  monitor_ref        text,                         -- pozycja w MSiG, jeśli jest
  summary            text,                         -- czytelny opis zmiany (generowany)
  unique (entity_id, entry_no)
);
create index krs_entry_date_idx on public.krs_entry (entity_id, entry_date desc);

-- Pojedyncze zmiany pól w ramach wpisu (diff odpisu pełnego).
create table public.krs_change (
  id                 bigint generated always as identity primary key,
  entry_id           bigint not null references public.krs_entry(id) on delete cascade,
  entity_id          uuid not null references public.entity(id) on delete cascade,
  section            smallint not null check (section between 1 and 6),  -- dział KRS
  category           text not null,                -- 'name','address','capital','board','shareholders','pkd','proxy',...
  field_path         text not null,                -- ścieżka w odpisie, np. 'dzial1.kapital.wysokoscKapitaluZakladowego'
  change_type        text not null check (change_type in ('added','removed','modified')),
  old_value          jsonb,
  new_value          jsonb
);
create index krs_change_entity_idx on public.krs_change (entity_id, category);
