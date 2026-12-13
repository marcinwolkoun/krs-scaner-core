/**
 * Monitor Sądowy i Gospodarczy: pobranie numerów, parsowanie wpisów KRS, ujawnianie osób.
 *   npm run msig -- sync 2025 [--from 1/2025] [--max 5] [--cache ./msig-cache]
 *   npm run msig -- parse plik.pdf            (bez bazy: statystyki numeru)
 *   npm run msig -- reveal [--krs 0000012345]
 * Wpisy KRS ogłaszano w MSiG do ok. 29.11.2025. Wymaga pdftotext i PERSON_ID_PEPPER.
 * Pobiera powoli (MSIG_DELAY_MS, domyślnie 3000 ms między plikami).
 */
import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { listIssues, downloadIssue, sleep } from '../connectors/msig/client.js';
import { parseMsigIssue } from '../persons/msig.js';
import { pdfToText } from '../persons/krs-pdf.js';
import { saveMsigIssue, revealFromMsig } from '../persons/msig-loader.js';
import { connect } from '../loaders/db.js';
import { normalizeKrs } from '../lib/identifiers.js';

const [cmd, ...rest] = process.argv.slice(2);
const opt = (name: string) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
const exists = (p: string) => access(p).then(() => true, () => false);

if (cmd === 'parse') {
  const r = parseMsigIssue(await pdfToText(rest[0]!, 'raw'));
  const by: Record<string, number> = {};
  for (const e of r.events) by[`${e.op}:${e.role}`] = (by[`${e.op}:${e.role}`] ?? 0) + 1;
  console.log({ pozycji: r.entries, zdarzenOsob: r.events.length, zPesel: r.events.filter((e) => e.pesel).length, wgRoli: by, ostrzezenia: r.warnings.slice(0, 10) });
} else if (cmd === 'sync') {
  const year = Number(rest[0]);
  if (!year) throw new Error('Podaj rok: msig sync 2025');
  const cache = opt('cache') ?? process.env.MSIG_CACHE_DIR ?? './msig-cache';
  const max = Number(opt('max') ?? Infinity);
  const from = opt('from');
  const delay = Number(process.env.MSIG_DELAY_MS ?? 3000);
  await mkdir(cache, { recursive: true });
  const sql = connect();
  const done = new Set((await sql<{ source_id: number }[]>`select source_id from etl.msig_issue where parsed_at is not null`).map((r) => r.source_id));
  let issues = (await listIssues(year)).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  if (from) issues = issues.slice(Math.max(0, issues.findIndex((i) => i.number === from)));
  let n = 0;
  for (const meta of issues) {
    if (done.has(meta.id)) continue;
    if (n++ >= max) break;
    const file = join(cache, `MSIG_${meta.number.replace('/', '_')}.pdf`);
    if (!(await exists(file))) { await writeFile(file, await downloadIssue(meta.id)); await sleep(delay); }
    const bytes = await readFile(file);
    const parsed = parseMsigIssue(await pdfToText(file, 'raw'));
    const saved = await saveMsigIssue(sql, meta, parsed, { sha256: createHash('sha256').update(bytes).digest(), storagePath: file });
    console.log(`${meta.number} (${meta.date}): pozycji ${parsed.entries}, zdarzeń osób ${saved}${parsed.warnings.length ? `, ostrzeżeń ${parsed.warnings.length}` : ''}`);
  }
  await sql.end();
} else if (cmd === 'reveal') {
  const sql = connect();
  const krs = opt('krs');
  console.log(await revealFromMsig(sql, { krs: krs ? normalizeKrs(krs) ?? undefined : undefined }));
  await sql.end();
} else {
  console.error('Użycie: msig sync <rok> | msig parse <plik.pdf> | msig reveal [--krs X]');
  process.exit(1);
}
