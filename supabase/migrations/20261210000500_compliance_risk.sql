-- =====================================================================
-- KRS Scaner :: 0500 :: Biała Lista VAT, KRZ, flagi ryzyka
-- =====================================================================

-- Historia sprawdzeń statusu VAT (Biała Lista MF). request_id to
-- identyfikator odpowiedzi MF, przydatny jako dowód należytej staranności.
create table public.vat_check (
  id                 bigint generated always as identity primary key,
  entity_id          uuid not null references public.entity(id) on delete cascade,
  checked_at         timestamptz not null default now(),
  as_of_date         date not null,
  status             public.vat_status not null,
  registration_date  date,
  removal_date       date,
  removal_basis      text,
  restoration_date   date,
  mf_request_id      text
);
create index vat_check_latest on public.vat_check (entity_id, as_of_date desc);

create table public.bank_account (
  entity_id          uuid not null references public.entity(id) on delete cascade,
  iban               varchar(34) not null,          -- 'PL' + 26 cyfr
  is_virtual         boolean not null default false,
  first_seen         date not null,
  last_seen          date not null,
  primary key (entity_id, iban)
);

-- Postępowania z Krajowego Rejestru Zadłużonych.
create table public.insolvency_proceeding (
  id                 uuid primary key default gen_random_uuid(),
  entity_id          uuid not null references public.entity(id) on delete cascade,
  proceeding_type    public.insolvency_type not null,
  case_signature     text not null,
  court              text,
  status             text not null,                 -- 'opened','in_progress','discontinued','closed','dismissed'
  opened_at          date,
  closed_at          date,
  receiver_name      text,                          -- syndyk / nadzorca / zarządca
  source_url         text,
  last_checked_at    timestamptz not null default now(),
  unique (entity_id, case_signature)
);

-- Flagi ryzyka: wynik reguł liczonych przez worker po każdej synchronizacji.
create table public.risk_flag (
  id                 bigint generated always as identity primary key,
  entity_id          uuid not null references public.entity(id) on delete cascade,
  flag               public.risk_flag_type not null,
  severity           public.severity not null,
  source             public.data_source not null,
  raised_at          timestamptz not null default now(),
  cleared_at         timestamptz,
  details            jsonb not null default '{}'::jsonb
);
create unique index risk_flag_active on public.risk_flag (entity_id, flag) where cleared_at is null;
