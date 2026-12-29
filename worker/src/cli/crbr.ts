/**
 * Beneficjenci rzeczywiści z oficjalnego API CRBR dla spółek z bazy.
 *   npm run crbr -- --limit 1500      (0 = tyle, ile zmieści się w czasie CRBR_MAX_MINUTES)
 * Log jest publiczny: tylko liczby. Przy HTTP 403/429 albo serii błędów przebieg kończy się od razu.
 */
import { HttpError } from '../connectors/core/http.js';
import { fetchCrbr, type CrbrAnswer } from '../crbr/api.js';
import { crbrTodo, saveCrbr } from '../crbr/loader.js';
import { connect } from '../loaders/db.js';

if (!process.env.PERSON_ID_PEPPER) throw new Error('Brak PERSON_ID_PEPPER');
const i = process.argv.indexOf('--limit');
const limit = i >= 0 ? Number(process.argv[i + 1]) : 1500;
const rps = Number(process.env.CRBR_RPS ?? 3), parallel = 3;
const maxMinutes = Number(process.env.CRBR_MAX_MINUTES ?? 90);
const deadline = Date.now() + maxMinutes * 60_000;
const sizeLimit = Number(process.env.DB_SIZE_LIMIT_MB ?? 5500);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const sql = connect();
const stats = { checked: 0, found: 0, beneficiaries: 0, failed: 0, left: 0 };
let stop = '', streak = 0, next = Date.now(), batch: { krs: string; answer: CrbrAnswer }[] = [];
const started = Date.now();
const tooBig = async () => {
  const [row] = await sql<{ mb: number }[]>`select (pg_database_size(current_database()) / 1048576)::int as mb`;
  return row!.mb >= sizeLimit;
};
let saving = Promise.resolve();
const flush = () => {
  const rows = batch; batch = [];
  return (saving = saving.then(async () => {
    stats.beneficiaries += await saveCrbr(sql, rows);
    if (!stop && await tooBig()) stop = `Baza osiągnęła ${sizeLimit} MB`;
  }));
};
let code = 0;
try {
  if (await tooBig()) stop = `Baza osiągnęła ${sizeLimit} MB`;
  const todo = stop ? [] : await crbrTodo(sql, limit > 0 ? limit : Math.ceil(rps * maxMinutes * 60));
  console.log(`do sprawdzenia: ${todo.length}`);
  const worker = async () => {
    while (!stop && Date.now() < deadline) {
      const krs = todo.shift();
      if (!krs) return;
      const at = (next = Math.max(next + 1000 / rps, Date.now()));
      await sleep(at - Date.now());
      try {
        const answer = await fetchCrbr(krs);
        streak = 0; stats.checked++; if (answer.found) stats.found++;
        batch.push({ krs, answer });
        if (batch.length >= 100) await flush();
      } catch (e) {
        if (!(e instanceof HttpError) && !(e as Error).message.startsWith('CRBR:')) throw e;
        stats.failed++;
        const status = e instanceof HttpError ? e.status : 0;
        if (status === 403 || status === 429) stop = `CRBR odmawia (HTTP ${status})`;
        else if (++streak >= 10) stop = `Seria błędów: ${(e as Error).message}`;
        else await sleep(2000 * streak);
      }
    }
  };
  await Promise.all(Array.from({ length: parallel }, worker));
  await flush();
  stats.left = todo.length;
} finally {
  const seconds = Math.round((Date.now() - started) / 1000);
  if (stop) console.log(stop);
  console.log(`przebieg CRBR: ${JSON.stringify({ ...stats, seconds })}`);
  const failed = stop && !stop.startsWith('Baza');
  await sql`insert into etl.run (job, started_at, finished_at, status, stats, error)
    values ('crbr', ${new Date(started)}, now(), ${failed ? 'error' : 'ok'}, ${sql.json({ ...stats, seconds })}, ${stop || null})`.catch(() => { code = 1; });
  if (failed) code = 1;
  await sql.end();
}
process.exitCode = code;
