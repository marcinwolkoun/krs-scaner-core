/**
 * Parsuje plik XML e-sprawozdania i wypisuje podsumowanie oraz wskaźniki.
 *   npm run fs:parse -- ścieżka/do/pliku.xml [--load <KRS>]
 * Z --load zapisuje sprawozdanie dla podmiotu o podanym KRS (DATABASE_URL).
 */
import { readFile } from 'node:fs/promises';
import { parseFinancialStatement } from '../fs-parser/parse.js';
import { summarize } from '../fs-parser/summarize.js';
import { computeRatios } from '../finance/ratios.js';
import { connect } from '../loaders/db.js';
import { loadStatement } from '../loaders/statement-loader.js';
import { normalizeKrs } from '../lib/identifiers.js';

const [file, flag, krsArg] = process.argv.slice(2);
if (!file) { console.error('Użycie: fs:parse <plik.xml> [--load <KRS>]'); process.exit(1); }
const p = parseFinancialStatement(await readFile(file, 'utf8'));
const cur = summarize(p.lines, 'current', p.schemaFamily);
console.log(JSON.stringify({
  schemat: `${p.schemaCode} ${p.schemaVersion ?? ''}`.trim(), okres: `${p.periodStart}..${p.periodEnd}`, krs: p.krs, nip: p.nip,
  wariantRZiS: p.plVariant, pozycji: p.lines.length, ostrzezenia: p.warnings,
  podsumowanie: cur, wskazniki: computeRatios(cur, summarize(p.lines, 'prior', p.schemaFamily)),
}, null, 2));

if (flag === '--load') {
  const krs = normalizeKrs(krsArg ?? p.krs ?? '');
  if (!krs) throw new Error('Podaj KRS: --load <KRS>');
  const sql = connect();
  const [e] = await sql<{ id: string }[]>`select id from public.entity where krs = ${krs}`;
  if (!e) throw new Error(`Brak podmiotu ${krs} w bazie – najpierw krs:fetch --load`);
  console.log('Zapisano:', await loadStatement(sql, e.id, p));
  await sql.end();
}
