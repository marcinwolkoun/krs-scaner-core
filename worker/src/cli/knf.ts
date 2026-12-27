/**
 * Ostrzeżenia publiczne KNF -> etl.knf_warning. Jedna strona, całą listę zastępujemy w jednej transakcji,
 * więc wpis usunięty przez KNF znika też u nas. Gdy strona wygląda podejrzanie, zostaje poprzednia lista.
 *   npm run knf
 */
import { httpGet } from '../connectors/core/http.js';
import { KNF_URL, parseKnfWarnings } from '../knf/warnings.js';
import { connect } from '../loaders/db.js';

const sql = connect();
const [run] = await sql<[{ id: number }]>`insert into etl.run (job) values ('knf.warnings') returning id`;
try {
  const { body } = await httpGet(KNF_URL, { accept: 'text/html', timeoutMs: 60_000 });
  const { sections, entries, rows } = parseKnfWarnings(new TextDecoder().decode(body));
  const [prev] = await sql<[{ n: number }]>`select count(*)::int as n from etl.knf_warning`;
  if (sections < 8 || entries < 300 || rows.length < 100 || rows.length < prev.n * 0.7) {
    throw new Error(`Lista KNF wygląda na niepełną: tabel ${sections}, wpisów ${entries}, z numerem KRS ${rows.length} (poprzednio ${prev.n})`);
  }
  const data = rows.map((r) => ({ krs: r.krs, kind: r.kind, started_by: r.startedBy, outcome: r.outcome, firms: r.firms }));
  await sql.begin(async (tx) => {
    await tx`delete from etl.knf_warning`;
    await tx`insert into etl.knf_warning ${tx(data)}`;
  });
  const stats = { sections, entries, rows: rows.length, companies: new Set(rows.map((r) => r.krs)).size };
  await sql`update etl.run set finished_at = now(), status = 'ok', stats = ${sql.json(stats)} where id = ${run.id}`;
  console.log('knf.warnings', stats);
} catch (e) {
  // samo „fetch failed” niczego nie mówi: przyczyna (np. przekroczony czas połączenia) jest w cause
  const cause = ((e as Error).cause as { code?: string } | undefined)?.code;
  const message = `${(e as Error).message}${cause ? ` (${cause})` : ''}`;
  await sql`update etl.run set finished_at = now(), status = 'failed', error = ${message} where id = ${run.id}`;
  console.error('knf.warnings BŁĄD', message);
  // jednorazowa niedostępność źródła nie jest awarią: błąd zostaje w etl.run, a przebieg kończy się błędem dopiero,
  // gdy lista nie odświeżyła się od 7 dni (po 14 dniach strona przestaje ją pokazywać)
  const [old] = await sql<[{ stale: boolean }]>`select coalesce(max(loaded_at) < now() - interval '7 days', false) as stale from etl.knf_warning`;
  if (old.stale) process.exitCode = 1;
  else console.log('::warning::knf.warnings: lista KNF nie została odświeżona');
} finally {
  await sql.end();
}
