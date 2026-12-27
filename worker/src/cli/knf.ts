/**
 * Ostrzeżenia publiczne KNF -> etl.knf_warning. KNF nie odpowiada serwerom GitHuba, więc listę pobiera serwer portalu
 * (supabase/functions/public-lists), a rezerwowo komputer (tools/knf, gałąź dane-knf). Całą listę zastępujemy
 * w jednej transakcji, więc wpis usunięty przez KNF znika też u nas. loaded_at = chwila pobrania z KNF, nie wczytania.
 *   npm run knf
 */
import { HttpError } from '../connectors/core/http.js';
import { parseKnfFile } from '../knf/file.js';
import { readList } from '../listy/zrodlo.js';
import { connect } from '../loaders/db.js';

const FILE_URL = 'https://raw.githubusercontent.com/marcinwolkoun/krs-scaner-core/dane-knf/knf.json';

const sql = connect();
const [run] = await sql<[{ id: number }]>`insert into etl.run (job) values ('knf.warnings') returning id`;
try {
  const [prev] = await sql<[{ n: number; at: Date | null }]>`select count(*)::int as n, max(loaded_at) as at from etl.knf_warning`;
  const got = await readList('knf', prev.at, (raw) => parseKnfFile(raw), FILE_URL);
  if (!got) {
    await sql`update etl.run set finished_at = now(), status = 'ok', stats = ${sql.json({ skipped: 'lista młodsza niż doba' })} where id = ${run.id}`;
    console.log('knf.warnings: lista młodsza niż doba');
  } else {
    const { fetchedAt, sections, entries, rows } = got.data;
    const fresh = !prev.at || fetchedAt > prev.at;
    if (fresh) {
      if (rows.length < prev.n * 0.7) throw new Error(`Lista KNF wygląda na niepełną: wierszy ${rows.length} (poprzednio ${prev.n})`);
      const data = rows.map((r) => ({ krs: r.krs, kind: r.kind, started_by: r.startedBy, outcome: r.outcome, firms: r.firms, loaded_at: fetchedAt }));
      await sql.begin(async (tx) => {
        await tx`delete from etl.knf_warning`;
        await tx`insert into etl.knf_warning ${tx(data)}`;
      });
    }
    const stats = { via: got.via, fetchedAt: fetchedAt.toISOString(), loaded: fresh, sections, entries, rows: rows.length, companies: new Set(rows.map((r) => r.krs)).size };
    await sql`update etl.run set finished_at = now(), status = 'ok', stats = ${sql.json(stats)} where id = ${run.id}`;
    console.log('knf.warnings', stats);
    if (Date.now() - fetchedAt.getTime() > 9 * 86_400_000) console.log('::warning::Lista KNF ma ponad 9 dni: żaden komputer jej nie odświeżył (tools/knf/README.md).');
  }
} catch (e) {
  const msg = (e as Error).message;
  await sql`update etl.run set finished_at = now(), status = 'failed', error = ${msg} where id = ${run.id}`;
  console.error('knf.warnings BŁĄD', msg);
  // Brak pliku lub połączenia nie psuje przebiegu dotacji: zostaje poprzednia lista. Błędem jest dopiero zły plik.
  if (e instanceof HttpError) console.log(`::warning::${msg}`);
  else process.exitCode = 1;
} finally {
  await sql.end();
}
