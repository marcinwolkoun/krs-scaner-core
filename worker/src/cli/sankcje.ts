/**
 * Polska lista sankcyjna MSWiA -> etl.sanction_pl. Każde wczytanie odświeża loaded_at wszystkich obecnych wpisów;
 * funkcja web_sanctions_pl pokazuje tylko wiersze z ostatniego wczytania, więc wpis usunięty z listy od razu znika.
 *   npm run sankcje [-- --dry]
 */
import { httpGet } from '../connectors/core/http.js';
import { connect } from '../loaders/db.js';
import { parseSanctions, SANCTIONS_URL } from '../sankcje/lista.js';

async function load() {
  const { body } = await httpGet(SANCTIONS_URL, { timeoutMs: 60_000, accept: 'text/html' });
  const list = parseSanctions(new TextDecoder().decode(body));
  // lista ma ponad 130 podmiotów; mniej oznacza zmianę układu strony, nie masowe wykreślenia (te zostają w tabeli z datą)
  if (list.entries < 100 || list.rows.length < 20) throw new Error(`Lista sankcyjna wygląda na niepełną: podmiotów ${list.entries}, spółek ${list.rows.length}`);
  return { list, stats: { entries: list.entries, removed: list.removed, companies: list.rows.length, byNip: list.rows.filter((r) => r.nip).length, updatedOn: list.updatedOn } };
}

if (process.argv.includes('--dry')) {
  console.log('sanctions.pl (próba)', (await load()).stats);
} else {
  const sql = connect();
  const [run] = await sql<[{ id: number }]>`insert into etl.run (job) values ('sanctions.pl') returning id`;
  try {
    const { list, stats } = await load();
    const at = new Date();
    const data = list.rows.map((r) => ({ key: r.krs ? `krs:${r.krs}` : `nip:${r.nip}`, krs: r.krs, nip: r.nip, listed_on: r.listedOn, source_updated_on: list.updatedOn, loaded_at: at }));
    await sql`insert into etl.sanction_pl ${sql(data)}
      on conflict (key) do update set listed_on = excluded.listed_on, source_updated_on = excluded.source_updated_on, loaded_at = excluded.loaded_at`;
    await sql`update etl.run set finished_at = now(), status = 'ok', stats = ${sql.json(stats)} where id = ${run.id}`;
    console.log('sanctions.pl', stats);
  } catch (e) {
    const msg = (e as Error).message;
    await sql`update etl.run set finished_at = now(), status = 'failed', error = ${msg} where id = ${run.id}`;
    console.error('sanctions.pl BŁĄD', msg);
    process.exitCode = 1;
  } finally {
    await sql.end();
  }
}
