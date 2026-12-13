-- Kursor systematycznego przejścia po numerach KRS (krok krs.discover w codziennym przebiegu).
create table if not exists etl.backfill_cursor (
  name        text primary key,
  position    bigint not null default 0,
  updated_at  timestamptz not null default now()
);
alter table etl.backfill_cursor enable row level security;
grant select, insert, update on etl.backfill_cursor to etl_worker;
