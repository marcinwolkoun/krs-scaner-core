/**
 * Ostrzeżenia publiczne KNF -> etl.knf_warning. Jedna strona, całą listę zastępujemy w jednej transakcji,
 * więc wpis usunięty przez KNF znika też u nas. Gdy strona wygląda podejrzanie, zostaje poprzednia lista.
 *   npm run knf
 */
import { HttpError, httpGet } from '../connectors/core/http.js';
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
  const msg = (e as Error).message;
  await sql`update etl.run set finished_at = now(), status = 'failed', error = ${msg} where id = ${run.id}`;
  console.error('knf.warnings BŁĄD', msg);
  // KNF nie wpuszcza części serwerowni i tego nie obchodzimy: zostaje poprzednia lista, a po 14 dniach strona przestaje ją pokazywać.
  // Błąd przebiegu zgłaszamy tylko wtedy, gdy strona odpowiedziała, ale nie dało się jej odczytać.
  if (e instanceof HttpError) console.log(`::warning::${msg}`);
  else process.exitCode = 1;
} finally {
  await sql.end();
}
