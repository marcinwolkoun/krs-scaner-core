-- =====================================================================
-- KRS Scaner :: 0800 :: mnożniki sektorowe, wyceny, peer groups, monitoring
-- Tabele użytkownika odwołują się do auth.users (Supabase Auth).
-- =====================================================================

create table public.sector_multiple (
  id                 bigint generated always as identity primary key,
  pkd_id             integer not null references public.pkd_code(id),   -- zwykle poziom działu (np. '62')
  as_of_date         date not null,
  source             public.multiple_source not null,
  ev_ebitda          numeric(10,2),
  ev_sales           numeric(10,2),
  pe                 numeric(10,2),
  sample_size        integer,
  illiquidity_discount_default numeric(5,4) not null default 0.25
                       check (illiquidity_discount_default between 0 and 0.6),
  notes              text,
  unique (pkd_id, as_of_date, source)
);

-- Zapisane scenariusze wyceny. inputs/results to jsonb walidowany schematem
-- zod w pakiecie `finance` (te same typy w Lovable i w workerze).
create table public.valuation (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null default auth.uid() references auth.users(id) on delete cascade,
  entity_id          uuid not null references public.entity(id) on delete cascade,
  method             public.valuation_method not null,
  base_fiscal_year   smallint not null,
  name               text,
  inputs             jsonb not null,    -- multiples: {multiple, value, discount}; dcf: {growth[], ebitdaMargin, wacc, g, capexPct, nwcPct, taxRate}
  results            jsonb not null,    -- {ev, netDebt, equityValue, sensitivity: [[...]]}
  engine_version     text not null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index valuation_user on public.valuation (user_id, created_at desc);

create table public.peer_group (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name               text not null,
  benchmark_pkd_id   integer references public.pkd_code(id),   -- porównanie z medianą branży
  created_at         timestamptz not null default now()
);
create table public.peer_group_member (
  peer_group_id      uuid not null references public.peer_group(id) on delete cascade,
  entity_id          uuid not null references public.entity(id) on delete cascade,
  position           smallint not null default 0,
  primary key (peer_group_id, entity_id)
);
-- limit 2-5 spółek egzekwowany triggerem (ograniczenie z modułu porównań)
create or replace function public.peer_group_limit() returns trigger language plpgsql as $$
begin
  if (select count(*) from public.peer_group_member where peer_group_id = new.peer_group_id) >= 5 then
    raise exception 'Peer group może mieć maksymalnie 5 spółek';
  end if;
  return new;
end $$;
create trigger peer_group_limit before insert on public.peer_group_member
  for each row execute function public.peer_group_limit();

-- Monitoring podmiotów (jak w Rejestr.io).
create table public.watchlist_item (
  user_id            uuid not null default auth.uid() references auth.users(id) on delete cascade,
  entity_id          uuid not null references public.entity(id) on delete cascade,
  notify_email       boolean not null default true,
  created_at         timestamptz not null default now(),
  primary key (user_id, entity_id)
);

-- Zdarzenia do powiadomień, generowane przez worker z krs_change, risk_flag,
-- vat_check i nowych sprawozdań. Fan-out do użytkowników w alert_delivery.
create table public.entity_event (
  id                 bigint generated always as identity primary key,
  entity_id          uuid not null references public.entity(id) on delete cascade,
  occurred_at        timestamptz not null,
  kind               text not null,     -- 'krs_change','risk_flag','vat_status','new_financials','krz'
  title              text not null,
  payload            jsonb not null default '{}'::jsonb
);
create index entity_event_ent on public.entity_event (entity_id, occurred_at desc);

create table public.alert_delivery (
  event_id           bigint not null references public.entity_event(id) on delete cascade,
  user_id            uuid not null references auth.users(id) on delete cascade,
  seen_at            timestamptz,
  emailed_at         timestamptz,
  primary key (event_id, user_id)
);
