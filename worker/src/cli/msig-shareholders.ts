/**
 * Wspólnicy z całego archiwum MSiG (wpisy KRS ogłaszano tam do końca listopada 2025).
 *   npm run msig:wspolnicy -- --from-year 2025 --to-year 2002 [--max-issues 50]
 * MSIG_MAX_MINUTES ogranicza czas; ostatnie MSIG_NAMES_MINUTES (domyślnie 20) idą na dopasowanie nazwisk.
 * Plików PDF nie zapisujemy, a PESEL trafia do bazy wyłącznie jako HMAC.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadIssue, listIssues, sleep, type MsigIssueMeta } from '../connectors/msig/client.js';
import { connect } from '../loaders/db.js';
import { pdfToText } from '../persons/krs-pdf.js';
import { parseMsigIssue } from '../persons/msig.js';
import { deadKrs, nameShareholders, saveShareholders } from '../persons/shareholder-names.js';

const args = process.argv.slice(2);
const opt = (name: string, def: number) => { const i = args.indexOf(`--${name}`); return i >= 0 ? Number(args[i + 1]) : def; };
if (!process.env.PERSON_ID_PEPPER) throw new Error('Brak PERSON_ID_PEPPER');
const total = Number(process.env.MSIG_MAX_MINUTES ?? 100), names = Number(process.env.MSIG_NAMES_MINUTES ?? 20);
const deadline = Date.now() + (total - names) * 60_000;
const delay = Number(process.env.MSIG_DELAY_MS ?? 1500);
const sizeLimit = Number(process.env.DB_SIZE_LIMIT_MB ?? 0);

/** Zmiana numeru wersji każe przeczytać całe archiwum od nowa (np. po poprawce parsera); zdarzenia się nie powtórzą. */
const PREFIX = 'msig-sh2:';

const sql = connect();
const dir = await mkdtemp(join(tmpdir(), 'msig-'));
const stats = { issues: 0, failed: 0, events: 0, left: 0 };
let full = false;
const tooBig = async () => {
  const [{ mb }] = await sql<[{ mb: number }]>`select (pg_database_size(current_database()) / 1048576)::int as mb`;
  return sizeLimit > 0 && mb >= sizeLimit;
};
try {
  const done = new Set((await sql<{ name: string }[]>`select name from etl.backfill_cursor where name like ${PREFIX + '%'}`).map((r) => r.name));
  const todo: MsigIssueMeta[] = [];
  for (let year = opt('from-year', 2025); year >= opt('to-year', 2002); year--) {
    todo.push(...(await listIssues(year)).filter((m) => !done.has(PREFIX + m.id)).sort((a, b) => b.id - a.id));
  }
  todo.splice(opt('max-issues', todo.length));
  console.log(`do przejrzenia: ${todo.length} numerów`);
  if (todo.length) {
    const dead = await deadKrs(sql);
    full = await tooBig();
    const worker = async () => {
      for (let meta = full ? undefined : todo.shift(); meta && Date.now() < deadline && !full; meta = todo.shift()) {
        const pdf = join(dir, `${meta.id}.pdf`);
        try {
          await writeFile(pdf, await downloadIssue(meta.id));
          const saved = await saveShareholders(sql, meta, parseMsigIssue(await pdfToText(pdf, 'raw')), dead);
          await sql`insert into etl.backfill_cursor (name, position) values (${PREFIX + meta.id}, ${saved})
                    on conflict (name) do update set position = excluded.position, updated_at = now()`;
          stats.events += saved;
          if (++stats.issues % 100 === 0) { full = await tooBig(); console.log(`${meta.number}: ${stats.issues} numerów, ${stats.events} zdarzeń`); }
        } catch (e) { stats.failed++; console.error(`${meta.number}: ${(e as Error).message}`); }
        await rm(pdf, { force: true });
        await sleep(delay);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Number(process.env.MSIG_PARALLEL ?? 1)) }, worker));
    stats.left = todo.length;
  }
  if (full) console.log(`Baza osiągnęła ${sizeLimit} MB: przerywam wczytywanie archiwum`);
  console.log('dopasowanie', await nameShareholders(sql, { maxMinutes: names }));
} finally {
  await rm(dir, { recursive: true, force: true });
  console.log(stats);
  await sql.end();
}
