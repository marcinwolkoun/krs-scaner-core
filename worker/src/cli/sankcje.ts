/**
 * Polska lista sankcyjna MSWiA -> etl.sanction_pl. gov.pl nie odpowiada serwerom GitHuba, więc listę pobiera serwer
 * portalu (supabase/functions/public-lists), a rezerwowo komputer (tools/sankcje, gałąź dane-sankcje).
 * loaded_at = chwila pobrania z gov.pl. Funkcja web_sanctions_pl pokazuje tylko wiersze z ostatniego pobrania,
 * więc wpis usunięty z listy od razu znika.
 *   npm run sankcje [-- --dry]   (--dry: sprawdź plik, bez bazy)
 */
import { HttpError } from '../connectors/core/http.js';
import { connect } from '../loaders/db.js';
import { readList } from '../listy/zrodlo.js';
import { parseSanctionsFile, type SanctionsFile } from '../sankcje/file.js';

const FILE_URL = 'https://raw.githubusercontent.com/marcinwolkoun/krs-scaner-core/dane-sankcje/sankcje.json';

const read = (loadedAt: Date | null) => readList('sankcje', loadedAt, (raw) => parseSanctionsFile(raw), FILE_URL);
const statsOf = (f: SanctionsFile) => ({ fetchedAt: f.fetchedAt.toISOString(), updatedOn: f.updatedOn, entries: f.entries, removed: f.removed, companies: f.rows.length, byNip: f.rows.filter((r) => r.nip).length });

if (process.argv.includes('--dry')) {
  const got = await read(null);
  console.log('sanctions.pl (próba)', got!.via, statsOf(got!.data));
} else {
  const sql = connect();
  const [run] = await sql<[{ id: number }]>`insert into etl.run (job) values ('sanctions.pl') returning id`;
  try {
    const [prev] = await sql<[{ n: number; at: Date | null }]>`
      select count(*)::int as n, max(loaded_at) as at from etl.sanction_pl where loaded_at = (select max(loaded_at) from etl.sanction_pl)`;
    const got = await read(prev.at);
    if (!got) {
      await sql`update etl.run set finished_at = now(), status = 'ok', stats = ${sql.json({ skipped: 'lista młodsza niż doba' })} where id = ${run.id}`;
      console.log('sanctions.pl: lista młodsza niż doba');
    } else {
      const f = got.data;
      const fresh = !prev.at || f.fetchedAt > prev.at;
      if (fresh) {
        if (f.rows.length < prev.n * 0.7) throw new Error(`Lista sankcyjna wygląda na niepełną: spółek ${f.rows.length} (poprzednio ${prev.n})`);
        const data = f.rows.map((r) => ({ key: r.krs ? `krs:${r.krs}` : `nip:${r.nip}`, krs: r.krs, nip: r.nip, listed_on: r.listedOn, source_updated_on: f.updatedOn, loaded_at: f.fetchedAt }));
        await sql`insert into etl.sanction_pl ${sql(data)}
          on conflict (key) do update set listed_on = excluded.listed_on, source_updated_on = excluded.source_updated_on, loaded_at = excluded.loaded_at`;
      }
      const stats = { via: got.via, ...statsOf(f), loaded: fresh };
      await sql`update etl.run set finished_at = now(), status = 'ok', stats = ${sql.json(stats)} where id = ${run.id}`;
      console.log('sanctions.pl', stats);
      if (Date.now() - f.fetchedAt.getTime() > 3 * 86_400_000) console.log('::warning::Lista sankcyjna ma ponad 3 dni: żaden komputer jej nie odświeżył (tools/sankcje/README.md).');
    }
  } catch (e) {
    const msg = (e as Error).message;
    await sql`update etl.run set finished_at = now(), status = 'failed', error = ${msg} where id = ${run.id}`;
    console.error('sanctions.pl BŁĄD', msg);
    // Brak pliku lub połączenia nie psuje przebiegu: zostaje poprzednia lista. Błędem jest dopiero zły plik.
    if (e instanceof HttpError) console.log(`::warning::${msg}`);
    else process.exitCode = 1;
  } finally {
    await sql.end();
  }
}
