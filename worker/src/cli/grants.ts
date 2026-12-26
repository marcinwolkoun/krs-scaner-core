/**
 * Dotacje unijne (MFiPR):
 *   1. nabory: najnowsze zestawienia krajowe, regionalne (16 województw) i Interreg -> etl.grant_call,
 *   2. dotacje przyznane: lista projektów 2021–2027 (CSV) dopasowana po nazwie do spółek z bazy -> etl.grant_project.
 * Każde uruchomienie wczytuje bieżące pliki od nowa (nabory: kilkaset wierszy; projekty: dopasowanie powtarzamy,
 * bo w bazie przybywa spółek). Kroki zapisują się w etl.run.
 *   npm run grants [-- --skip projects]
 */
import { Readable } from 'node:stream';
import { connect } from '../loaders/db.js';
import { parseCalls, type GrantCall, type GrantScope } from '../grants/calls.js';
import { csvRows, matchProject, NameIndex, projectColumns, type GrantProject } from '../grants/projects.js';
import { fetchWithRetry, latestFile } from '../grants/sources.js';
import { readXlsx } from '../grants/xlsx.js';

const skip = new Set((process.argv[process.argv.indexOf('--skip') + 1] ?? '').split(',').filter(Boolean));
const sql = connect();
await sql`set lock_timeout = '3s'`.catch(() => undefined);

async function step(job: string, fn: () => Promise<unknown>) {
  if (skip.has(job.split('.')[1]!)) return;
  const [run] = await sql<[{ id: number }]>`insert into etl.run (job) values (${job}) returning id`;
  try {
    const stats = await fn();
    await sql`update etl.run set finished_at = now(), status = 'ok', stats = ${sql.json((stats ?? {}) as never)} where id = ${run.id}`;
    console.log(job, stats);
  } catch (e) {
    await sql`update etl.run set finished_at = now(), status = 'failed', error = ${(e as Error).message} where id = ${run.id}`;
    console.error(job, 'BŁĄD', (e as Error).message);
    process.exitCode = 1;
  }
}

async function saveSource(kind: string, url: string, published: string, rows: number, stats: object = {}) {
  await sql`insert into etl.grant_source (kind, url, published_at, loaded_at, rows, stats)
    values (${kind}, ${url}, ${published}, now(), ${rows}, ${sql.json(stats as never)})
    on conflict (kind) do update set url = excluded.url, published_at = excluded.published_at, loaded_at = now(), rows = excluded.rows, stats = excluded.stats`;
}

await step('grants.calls', async () => {
  const started = new Date();
  const all: GrantCall[] = [];
  const perScope: Record<string, number> = {};
  for (const scope of ['national', 'regional', 'interreg'] as GrantScope[]) {
    const file = await latestFile(scope);
    if (!file) { perScope[scope] = -1; continue; }
    const buf = Buffer.from(await (await fetchWithRetry(file.url)).arrayBuffer());
    const calls = parseCalls(readXlsx(buf), scope, file.url);
    if (!calls.length) throw new Error(`Zestawienie ${scope} bez naborów – zmienił się układ pliku? ${file.url}`);
    all.push(...calls);
    perScope[scope] = calls.length;
    await saveSource(scope, file.url, file.date, calls.length);
  }
  const byWoj: Record<string, number> = {};
  for (const c of all) if (c.voivodeship) byWoj[c.voivodeship] = (byWoj[c.voivodeship] ?? 0) + 1;
  const rows = all.map((c) => ({
    id: c.id, scope: c.scope, voivodeship: c.voivodeship, program: c.program, action_no: c.actionNo, title: c.title, area: c.area, mode: c.mode,
    starts_on: c.startsOn, ends_on: c.endsOn, date_note: c.dateNote, institution: c.institution, budget_pln: c.budgetPln, url: c.url,
    url_note: c.urlNote, for_business: c.forBusiness, target: c.target, notes: c.notes, is_new: c.isNew, source_file: c.sourceFile, last_seen: started,
  }));
  await sql.begin(async (tx) => {
    for (let i = 0; i < rows.length; i += 200) {
      await tx`insert into etl.grant_call ${tx(rows.slice(i, i + 200))}
        on conflict (id) do update set scope = excluded.scope, voivodeship = excluded.voivodeship, program = excluded.program,
          action_no = excluded.action_no, title = excluded.title, area = excluded.area, mode = excluded.mode, starts_on = excluded.starts_on,
          ends_on = excluded.ends_on, date_note = excluded.date_note, institution = excluded.institution, budget_pln = excluded.budget_pln,
          url = excluded.url, url_note = excluded.url_note, for_business = excluded.for_business, target = excluded.target, notes = excluded.notes,
          is_new = excluded.is_new, source_file = excluded.source_file, last_seen = excluded.last_seen`;
    }
    // nabory, których nie ma już w bieżących zestawieniach (zakończone, poprawione albo usunięte przez MFiPR)
    await tx`delete from etl.grant_call where last_seen < ${started}`;
  });
  return { total: all.length, ...perScope, byWoj };
});

await step('grants.projects', async () => {
  const file = await latestFile('projects');
  if (!file) return { skipped: 'brak pliku listy projektów' };
  const period = /2014_2020/.test(file.url) ? '2014-2020' : '2021-2027';
  const index = new NameIndex();
  let lastId = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const batch = await sql<{ id: string; name: string }[]>`
      select id, name from public.entity where krs is not null and id > ${lastId}::uuid order by id limit 20000`;
    for (const e of batch) index.add(e.name, e.id);
    if (batch.length < 20000) break;
    lastId = batch.at(-1)!.id;
  }
  const started = new Date();
  const res = await fetchWithRetry(file.url);
  const text = Readable.fromWeb(res.body as never).setEncoding('utf8');
  let cols: ReturnType<typeof projectColumns> = null;
  let rowsRead = 0;
  const found = new Map<string, GrantProject>();
  for await (const row of csvRows(text)) {
    if (!cols) { cols = projectColumns(row); continue; }
    rowsRead++;
    const p = matchProject(row, cols, index, period);
    if (p) found.set(`${p.contractNo}|${p.entityId}`, p);
  }
  if (!cols) throw new Error(`Lista projektów bez nagłówka – zmienił się układ pliku? ${file.url}`);
  if (rowsRead < 1000) throw new Error(`Lista projektów ma tylko ${rowsRead} wierszy – przerwane pobieranie?`);
  const rows = [...found.values()].map((p) => ({
    contract_no: p.contractNo, entity_id: p.entityId, title: p.title, program: p.program, fund: p.fund, priority: p.priority, measure: p.measure,
    total_value: p.totalValue, eu_amount: p.euAmount, eu_rate: p.euRate, voivodeships: p.voivodeships, starts_on: p.startsOn, ends_on: p.endsOn,
    period: p.period, last_seen: started,
  }));
  for (let i = 0; i < rows.length; i += 500) {
    await sql`insert into etl.grant_project ${sql(rows.slice(i, i + 500))}
      on conflict (contract_no, entity_id) do update set title = excluded.title, program = excluded.program, fund = excluded.fund,
        priority = excluded.priority, measure = excluded.measure, total_value = excluded.total_value, eu_amount = excluded.eu_amount,
        eu_rate = excluded.eu_rate, voivodeships = excluded.voivodeships, starts_on = excluded.starts_on, ends_on = excluded.ends_on,
        period = excluded.period, last_seen = excluded.last_seen`;
  }
  // projekty z tego samego okresu, których nie ma już na liście (np. rozwiązane umowy)
  const removed = await sql`delete from etl.grant_project where period = ${period} and last_seen < ${started}`;
  const companies = new Set(rows.map((r) => r.entity_id)).size;
  const stats = { rows: rowsRead, matched: rows.length, companies, removed: removed.count, names: index.size };
  await saveSource('projects', file.url, file.date, rows.length, stats);
  return stats;
});

await sql.end();
