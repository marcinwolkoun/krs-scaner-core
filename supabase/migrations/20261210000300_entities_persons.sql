-- =====================================================================
-- KRS Scaner :: 0300 :: podmioty i osoby
-- =====================================================================

create table public.entity (
  id                 uuid primary key default gen_random_uuid(),
  registry           public.registry_type not null default 'krs_p',
  krs                char(10) unique check (krs ~ '^[0-9]{10}$'),
  nip                char(10) unique check (nip ~ '^[0-9]{10}$'),
  regon              varchar(14) unique check (regon ~ '^([0-9]{9}|[0-9]{14})$'),
  country            char(2) not null default 'PL',     -- ISO 3166-1
  foreign_reg_no     text,                              -- nr w rejestrze zagranicznym
  name               text not null,
  short_name         text,
  name_norm          text generated always as (public.normalize_text(name)) stored,
  legal_form         public.legal_form not null,
  status             public.entity_status not null default 'active',
  registered_at      date,                              -- data wpisu do KRS
  deregistered_at    date,
  share_capital      numeric(20,2),
  share_capital_paid numeric(20,2),
  capital_currency   char(3) not null default 'PLN',
  -- adres siedziby (TERYT pozwala agregować po województwie/powiecie)
  voivodeship        text,
  county             text,
  municipality       text,
  city               text,
  postal_code        varchar(6),
  street             text,
  building_no        text,
  unit_no            text,
  teryt_voiv         char(2),                           -- kod województwa TERYT (02..32)
  website            text,
  email              text,
  is_listed          boolean not null default false,    -- notowana na GPW/NC
  is_public_interest boolean not null default false,    -- JZP (wpływa na badanie sprawozdań)
  -- zdenormalizowane pola na kartę spółki i listy (aktualizowane przez ETL)
  primary_pkd_id     integer references public.pkd_code(id),
  latest_fiscal_year smallint,
  latest_revenue     numeric(20,2),
  employees_band     text,
  last_synced_at     timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint entity_pl_has_id check (country <> 'PL' or krs is not null or nip is not null or regon is not null)
);
create index entity_name_trgm   on public.entity using gin (name_norm extensions.gin_trgm_ops);
create index entity_status_idx  on public.entity (status);
create index entity_pkd_voiv    on public.entity (primary_pkd_id, teryt_voiv);
create index entity_revenue_idx on public.entity (latest_revenue desc nulls last);

-- Poprzednie nazwy / nazwy skrócone, by wyszukiwać też po historycznych nazwach.
create table public.entity_name_history (
  id          bigint generated always as identity primary key,
  entity_id   uuid not null references public.entity(id) on delete cascade,
  name        text not null,
  name_norm   text generated always as (public.normalize_text(name)) stored,
  valid_from  date,
  valid_to    date
);
create index entity_name_history_trgm on public.entity_name_history using gin (name_norm extensions.gin_trgm_ops);
create index entity_name_history_ent  on public.entity_name_history (entity_id);

-- Kody PKD podmiotu (KRS dział 3 i/lub REGON), w obu wersjach klasyfikacji.
create table public.entity_pkd (
  entity_id   uuid not null references public.entity(id) on delete cascade,
  pkd_id      integer not null references public.pkd_code(id),
  is_primary  boolean not null default false,
  source      public.data_source not null,
  valid_from  date,
  valid_to    date,
  primary key (entity_id, pkd_id, source)
);
create index entity_pkd_pkd_idx on public.entity_pkd (pkd_id) where valid_to is null;
create unique index entity_pkd_one_primary
  on public.entity_pkd (entity_id, source)
  where is_primary and valid_to is null;

-- Osoby fizyczne. RODO: PESEL nigdy w postaci jawnej. Do deduplikacji
-- służy skrót HMAC (pesel_hmac) liczony w workerze z sekretem (pepper),
-- oraz klucz tożsamości z imion, nazwiska i fragmentu PESEL z odpisu.
create table public.person (
  id               uuid primary key default gen_random_uuid(),
  first_name       text not null,
  second_names     text,
  last_name        text not null,
  full_name_norm   text generated always as
                     (public.normalize_text(first_name || ' ' || coalesce(second_names || ' ', '') || last_name)) stored,
  pesel_hmac       bytea unique,                  -- HMAC-SHA256(PESEL, pepper); null gdy brak pełnego PESEL
  identity_key     text not null,                 -- deterministyczny klucz dopasowania (np. imię|nazwisko|maska PESEL)
  identity_confidence numeric(3,2) not null default 0.50 check (identity_confidence between 0 and 1),
  citizenship      char(2),
  residence_country char(2),
  birth_year       smallint,                      -- jeśli wynika z PESEL/CRBR; brak pełnej daty
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index person_name_trgm on public.person using gin (full_name_norm extensions.gin_trgm_ops);
create index person_identity  on public.person (identity_key);

-- Wynik scalania duplikatów osób (np. ten sam człowiek w dwóch odpisach).
create table public.person_merge (
  merged_id    uuid primary key,                  -- usunięty rekord
  into_id      uuid not null references public.person(id),
  reason       text not null,
  merged_at    timestamptz not null default now()
);
