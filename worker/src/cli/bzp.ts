/**
 * Przetargi krajowe (BZP) -> etl.bzp_notice, etl.bzp_winner. Najpierw nowe dni, potem archiwum wstecz do BZP_SINCE.
 * Każdy dzień zapisuje się w całości w jednej transakcji i jest odznaczany w etl.bzp_day, więc przerwany przebieg wznawia się sam.
 *   npm run bzp        BZP_MAX_MINUTES (80), BZP_SINCE (2021-01-01), DB_SIZE_LIMIT_MB (powyżej tylko nowe dni)
 */
import { connect } from '../loaders/db.js';
import { resultNotices } from '../bzp/api.js';
import { toAward, type BzpAward } from '../bzp/notices.js';

const sql = connect();
const deadline = Date.now() + Number(process.env.BZP_MAX_MINUTES ?? 80) * 60_000;
const since = process.env.BZP_SINCE ?? '2021-01-01';
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

async function loadDay(day: string) {
  const byId = new Map<string, BzpAward>(); // API potrafi zwrócić to samo ogłoszenie dwa razy w jednym dniu
  let notices = 0;
  for await (const page of resultNotices(day)) {
    notices += page.length;
    for (const n of page) { const a = toAward(n); if (a) byId.set(a.objectId, a); }
  }
  const awards = [...byId.values()];
  const all = awards.flatMap((a) => a.winners);
  // dwa osobne wyszukania: z „or” baza przeglądała całą tabelę zamiast indeksów
  const known = await sql<{ nip: string; regon: string | null }[]>`
    select nip, regon from public.entity where nip = any(${[...new Set(all.flatMap((w) => w.nip ?? []))]}::bpchar[])
    union
    select nip, regon from public.entity where regon = any(${[...new Set(all.flatMap((w) => (w.nip ? [] : w.regon ?? [])))]}::text[])`;
  const nips = new Set(known.map((k) => k.nip));
  const byRegon = new Map(known.filter((k) => k.regon && k.nip).map((k) => [k.regon!, k.nip]));
  const rows = awards.map((a) => ({
    ...a, count: a.winners.length,
    // osoby fizyczne prowadzące działalność pomijamy; zostają podmioty z bazy i nazwy z formą prawną
    nips: [...new Set(a.winners.flatMap((w) => (w.nip ? (w.company || nips.has(w.nip) ? [w.nip] : []) : byRegon.get(w.regon ?? '') ?? [])))],
  })).filter((a) => a.nips.length);
  await sql.begin(async (tx) => {
    if (rows.length) await tx`
      with src as (select * from jsonb_to_recordset(${tx.json(rows.map((r) => ({ object_id: r.objectId, published: r.published, title: r.title, buyer: r.buyer, buyer_city: r.buyerCity, cpv: r.cpv, winners: r.count, consortium: r.consortium, value: r.value, nips: r.nips })) as never)})
          as x(object_id uuid, published date, title text, buyer text, buyer_city text, cpv text, winners smallint, consortium boolean, value numeric, nips text[])),
      ins as (insert into etl.bzp_notice (object_id, published, title, buyer, buyer_city, cpv, winners, consortium, value)
              select object_id, published, title, buyer, buyer_city, cpv, winners, consortium, value from src
              on conflict (object_id) do update set winners = excluded.winners, consortium = excluded.consortium, value = excluded.value
              returning id, object_id)
      insert into etl.bzp_winner (nip, notice_id)
      select n::bigint, ins.id from ins join src using (object_id) cross join lateral unnest(src.nips) n
      on conflict do nothing`;
    await tx`insert into etl.bzp_day (day, notices, kept) values (${day}, ${notices}, ${rows.length})
      on conflict (day) do update set notices = excluded.notices, kept = excluded.kept, loaded_at = now()`;
  });
  return { notices, kept: rows.length };
}

const [run] = await sql<[{ id: number }]>`insert into etl.run (job) values ('bzp.awards') returning id`;
const stats = { days: 0, notices: 0, kept: 0, oldest: '' };
try {
  // dzień jest gotowy, gdy wczytano go po jego zakończeniu (z zapasem na strefę czasową)
  const done = new Set((await sql<{ day: string }[]>`select day::text from etl.bzp_day where loaded_at > day + interval '27 hours'`).map((r) => r.day));
  const [{ mb }] = await sql<[{ mb: number }]>`select (pg_database_size(current_database()) / 1048576)::int as mb`;
  const archive = mb < Number(process.env.DB_SIZE_LIMIT_MB ?? 5000);
  const today = Date.now();
  for (let t = today; iso(t) >= since && Date.now() < deadline; t -= 864e5) {
    const day = iso(t);
    if (done.has(day)) continue;
    if (!archive && today - t > 14 * 864e5) break;
    const r = await loadDay(day);
    stats.days++; stats.notices += r.notices; stats.kept += r.kept; stats.oldest = day;
  }
  // zestawienia dla /przetargi i stron zamawiających
  await sql`select public.refresh_bzp_stats()`;
  await sql`update etl.run set finished_at = now(), status = 'ok', stats = ${sql.json(stats)} where id = ${run.id}`;
} catch (e) {
  await sql`update etl.run set finished_at = now(), status = 'failed', stats = ${sql.json(stats)}, error = ${(e as Error).message} where id = ${run.id}`;
  process.exitCode = 1;
  console.error((e as Error).message);
}
console.log(stats);
await sql.end();
