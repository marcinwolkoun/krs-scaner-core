-- =====================================================================
-- KRS Scaner :: 1213-0100 :: Kolejka masowego zasilania spółkami
-- Numery KRS odkrywane z biuletynu zmian API KRS (codziennie), z Monitora
-- Sądowego (archiwum wpisów) i z powiązań (spółki-matki). Worker pobiera
-- odpisy z oficjalnego API KRS w tempie zgodnym z limitami konektora.
-- =====================================================================

create table etl.krs_queue (
  krs            char(10) primary key check (krs ~ '^\d{10}$'),
  priority       smallint not null default 5,     -- 1 = zmiana z biuletynu, 3 = spółka-matka, 5 = archiwum MSiG
  reason         text not null,
  discovered_at  timestamptz not null default now(),
  next_due_at    timestamptz not null default now(),
  attempts       integer not null default 0,
  last_attempt_at timestamptz,
  done_at        timestamptz,
  last_error     text
);
create index krs_queue_due on etl.krs_queue (priority, next_due_at) where done_at is null;

-- Ponowne zgłoszenie numeru (np. kolejna zmiana w biuletynie) wznawia go z wyższym priorytetem.
create or replace function etl.enqueue_krs(numbers text[], why text, prio smallint default 5)
returns integer language sql as $$
  with ins as (
    insert into etl.krs_queue as q (krs, priority, reason)
    select distinct lpad(n, 10, '0'), prio, why from unnest(numbers) n where n ~ '^\d{1,10}$'
    on conflict (krs) do update
      set done_at = null, next_due_at = now(),
          priority = least(q.priority, excluded.priority),
          reason = case when excluded.priority < q.priority then excluded.reason else q.reason end
      where (q.done_at is not null and q.done_at < now() - interval '1 hour') or excluded.priority < q.priority
    returning 1
  ) select count(*)::int from ins;
$$;
revoke execute on function etl.enqueue_krs(text[], text, smallint) from public;
