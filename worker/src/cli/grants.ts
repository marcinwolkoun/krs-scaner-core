/**
 * Dotacje unijne (MFiPR):
 *   1. nabory: najnowsze zestawienia krajowe, regionalne (16 województw) i Interreg -> etl.grant_call,
 *      oraz roczne harmonogramy naborów programów (XLSX; PDF tylko jako link) -> etl.grant_call (origin 'schedule') i etl.grant_schedule,
 *   2. dotacje przyznane: lista projektów 2021–2027 (CSV) dopasowana po nazwie do spółek z bazy -> etl.grant_project,
 *   3. to samo dla listy projektów 2014–2020 (gov.pl, XLSX) raz w tygodniu (lista jest zamknięta, rośnie tylko nasza baza).
 * Każde uruchomienie wczytuje bieżące pliki od nowa (nabory: kilkaset wierszy; projekty: dopasowanie powtarzamy,
 * bo w bazie przybywa spółek). Kroki zapisują się w etl.run.
 *   npm run grants [-- --skip projects,projects2014,schedules]
 */
import { Readable } from 'node:stream';
import { connect } from '../loaders/db.js';
import { parseCalls, type GrantCall, type GrantScope } from '../grants/calls.js';
import { csvRows, matchProject, NameIndex, projectColumns, type GrantProject } from '../grants/projects.js';
import { dropKnown, parseSchedule, SCHEDULES_PAGE, scheduleTarget } from '../grants/schedules.js';
import { fetchWithRetry, latest2014File, latestFile, listScheduleFiles, search2014Log } from '../grants/sources.js';
import { readXlsx } from '../grants/xlsx.js';
import { xlsxRows, zipEntries } from '../grants/xlsx-stream.js';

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
  // roczne harmonogramy programów; błąd harmonogramów nie zatrzymuje miesięcznych zestawień
  let schedulesOk = false;
  const sched = { files: 0, xlsx: 0, pdf: 0, rows: 0, added: 0, unknown: 0, failed: 0 };
  if (!skip.has('schedules')) {
    try {
      const files = await listScheduleFiles(SCHEDULES_PAGE);
      if (!files.length) throw new Error('pusta lista harmonogramów');
      const fromSchedules: GrantCall[] = [];
      const scheduleRows: Record<string, unknown>[] = [];
      for (const f of files) {
        const target = scheduleTarget(f.title);
        if (!target) { sched.unknown++; continue; }
        sched.files++;
        const type = /\.xlsx$/i.test(f.url) ? 'xlsx' : /\.pdf$/i.test(f.url) ? 'pdf' : 'inny';
        let rows = 0;
        if (type === 'xlsx') {
          try {
            const buf = Buffer.from(await (await fetchWithRetry(f.url, { signal: AbortSignal.timeout(120_000) })).arrayBuffer());
            const calls = parseSchedule(readXlsx(buf), target, f.url);
            rows = calls.length;
            fromSchedules.push(...calls);
            sched.xlsx++;
          } catch (e) { sched.failed++; console.error('harmonogram', f.url, (e as Error).message); }
        } else sched.pdf++;
        const published = /\/uploads\/(\d{4})\/(\d{2})\//.exec(f.url);
        scheduleRows.push({ url: f.url, title: f.title, label: target.label, scope: target.scope, voivodeship: target.voivodeship, program: target.program,
          file_type: type, published_month: published ? `${published[1]}-${published[2]}-01` : null, rows, last_seen: started });
      }
      sched.rows = fromSchedules.length;
      const fresh = dropKnown(fromSchedules, all);
      sched.added = fresh.length;
      all.push(...fresh);
      await sql.begin(async (tx) => {
        await tx`insert into etl.grant_schedule ${tx(scheduleRows)}
          on conflict (url) do update set title = excluded.title, label = excluded.label, scope = excluded.scope, voivodeship = excluded.voivodeship,
            program = excluded.program, file_type = excluded.file_type, published_month = excluded.published_month, rows = excluded.rows, last_seen = excluded.last_seen`;
        await tx`delete from etl.grant_schedule where last_seen < ${started}`;
      });
      schedulesOk = true;
    } catch (e) { console.error('harmonogramy BŁĄD', (e as Error).message); }
  }
  const byWoj: Record<string, number> = {};
  for (const c of all) if (c.voivodeship) byWoj[c.voivodeship] = (byWoj[c.voivodeship] ?? 0) + 1;
  const rows = all.map((c) => ({
    id: c.id, scope: c.scope, voivodeship: c.voivodeship, program: c.program, action_no: c.actionNo, title: c.title, area: c.area, mode: c.mode,
    starts_on: c.startsOn, ends_on: c.endsOn, date_note: c.dateNote, institution: c.institution, budget_pln: c.budgetPln, url: c.url,
    url_note: c.urlNote, for_business: c.forBusiness, target: c.target, notes: c.notes, is_new: c.isNew, source_file: c.sourceFile, origin: c.origin, last_seen: started,
  }));
  await sql.begin(async (tx) => {
    for (let i = 0; i < rows.length; i += 200) {
      await tx`insert into etl.grant_call ${tx(rows.slice(i, i + 200))}
        on conflict (id) do update set scope = excluded.scope, voivodeship = excluded.voivodeship, program = excluded.program,
          action_no = excluded.action_no, title = excluded.title, area = excluded.area, mode = excluded.mode, starts_on = excluded.starts_on,
          ends_on = excluded.ends_on, date_note = excluded.date_note, institution = excluded.institution, budget_pln = excluded.budget_pln,
          url = excluded.url, url_note = excluded.url_note, for_business = excluded.for_business, target = excluded.target, notes = excluded.notes,
          is_new = excluded.is_new, source_file = excluded.source_file, origin = excluded.origin, last_seen = excluded.last_seen`;
    }
    // nabory, których nie ma już w bieżących zestawieniach (zakończone, poprawione albo usunięte przez MFiPR)
    // (gdy harmonogramy się nie wczytały, zostawiamy poprzednie wiersze z harmonogramów)
    if (schedulesOk || skip.has('schedules')) await tx`delete from etl.grant_call where last_seen < ${started}`;
    else await tx`delete from etl.grant_call where last_seen < ${started} and origin = 'list'`;
  });
  return { total: all.length, ...perScope, schedules: sched, byWoj };
});

async function entityIndex(): Promise<NameIndex> {
  const index = new NameIndex();
  let lastId = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const batch = await sql<{ id: string; name: string }[]>`
      select id, name from public.entity where krs is not null and id > ${lastId}::uuid order by id limit 20000`;
    for (const e of batch) index.add(e.name, e.id);
    if (batch.length < 20000) break;
    lastId = batch.at(-1)!.id;
  }
  return index;
}

/** Dopasowanie wierszy listy projektów do spółek i zapis; nagłówek szukamy w pierwszych wierszach (nad nim bywa tytuł). */
async function loadProjects(kind: string, url: string, published: string, period: string, rows: AsyncIterable<string[]>) {
  const index = await entityIndex();
  const started = new Date();
  let cols: ReturnType<typeof projectColumns> = null;
  let rowsRead = 0, preamble = 0;
  const firstRows: string[][] = [];
  const found = new Map<string, GrantProject>();
  for await (const row of rows) {
    if (!cols) {
      cols = projectColumns(row);
      if (!cols && ++preamble <= 10) { firstRows.push(row.slice(0, 40)); continue; }
      if (!cols) break;
      continue;
    }
    rowsRead++;
    const p = matchProject(row, cols, index, period);
    if (p) found.set(`${p.contractNo}|${p.entityId}`, p);
  }
  // w błędzie tylko nagłówki kolumn (bez danych beneficjentów – logi są publiczne)
  if (!cols) throw new Error(`Lista projektów ${period} bez rozpoznanego nagłówka – zmienił się układ pliku? ${url} Nagłówki: ${JSON.stringify(firstRows.filter((r) => r.filter(Boolean).length > 4).slice(0, 2).map((r) => r.map((x) => x.slice(0, 40))))}`);
  if (rowsRead < 1000) throw new Error(`Lista projektów ${period} ma tylko ${rowsRead} wierszy – przerwane pobieranie?`);
  const out = [...found.values()].map((p) => ({
    contract_no: p.contractNo, entity_id: p.entityId, title: p.title, program: p.program, fund: p.fund, priority: p.priority, measure: p.measure,
    total_value: p.totalValue, eu_amount: p.euAmount, eu_rate: p.euRate, voivodeships: p.voivodeships, starts_on: p.startsOn, ends_on: p.endsOn,
    period: p.period, last_seen: started,
  }));
  for (let i = 0; i < out.length; i += 500) {
    await sql`insert into etl.grant_project ${sql(out.slice(i, i + 500))}
      on conflict (contract_no, entity_id) do update set title = excluded.title, program = excluded.program, fund = excluded.fund,
        priority = excluded.priority, measure = excluded.measure, total_value = excluded.total_value, eu_amount = excluded.eu_amount,
        eu_rate = excluded.eu_rate, voivodeships = excluded.voivodeships, starts_on = excluded.starts_on, ends_on = excluded.ends_on,
        period = excluded.period, last_seen = excluded.last_seen`;
  }
  // projekty z tego samego okresu, których nie ma już na liście (np. rozwiązane umowy)
  const removed = await sql`delete from etl.grant_project where period = ${period} and last_seen < ${started}`;
  const companies = new Set(out.map((r) => r.entity_id)).size;
  const stats = { rows: rowsRead, matched: out.length, companies, removed: removed.count, names: index.size };
  await saveSource(kind, url, published, out.length, stats);
  return stats;
}

await step('grants.projects', async () => {
  const file = await latestFile('projects');
  if (!file) return { skipped: 'brak pliku listy projektów' };
  const res = await fetchWithRetry(file.url);
  const text = Readable.fromWeb(res.body as never).setEncoding('utf8');
  return loadProjects('projects', file.url, file.date, '2021-2027', csvRows(text));
});

/** Plik listy 2014–2020: XLSX, CSV albo ZIP z jednym z nich. */
async function* rows2014(buf: Buffer): AsyncGenerator<string[]> {
  if (buf.readUInt32LE(0) === 0x04034b50) {
    const entries = zipEntries(buf);
    if (entries.some((e) => e.name === 'xl/workbook.xml')) { yield* xlsxRows(buf); return; }
    const inner = entries.filter((e) => /\.(xlsx|csv)$/i.test(e.name)).sort((a, b) => b.size - a.size)[0];
    if (!inner) throw new Error(`ZIP bez XLSX/CSV: ${entries.map((e) => e.name).join(', ')}`);
    const { inflateRawSync } = await import('node:zlib');
    const data = buf.subarray(inner.start, inner.start + inner.size);
    yield* rows2014(inner.method === 0 ? Buffer.from(data) : inflateRawSync(data));
    return;
  }
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buf.subarray(0, 200_000));
  const enc = utf8.includes('\uFFFD') ? 'windows-1250' : 'utf-8';
  const text = new TextDecoder(enc).decode(buf);
  const sep = (text.slice(0, 5000).match(/;/g)?.length ?? 0) >= (text.slice(0, 5000).match(/,/g)?.length ?? 0) ? ';' : ',';
  yield* csvRows((async function* () { yield text; })(), sep);
}

await step('grants.projects2014', async () => {
  // lista zamknięta: wczytujemy raz w tygodniu albo po zmianie pliku
  const [prev] = await sql<{ url: string; loaded_at: Date }[]>`select url, loaded_at from etl.grant_source where kind = 'projects2014'`;
  const file = await latest2014File();
  if (!file) return { skipped: 'nie znaleziono strony listy projektów 2014–2020 na gov.pl', tried: search2014Log.slice(0, 30) };
  if (prev && prev.url === file.url && Date.now() - prev.loaded_at.getTime() < 6.5 * 864e5 && !process.env.GRANTS_FORCE) {
    return { skipped: 'wczytane w ostatnim tygodniu', url: file.url };
  }
  const buf = Buffer.from(await (await fetchWithRetry(file.url)).arrayBuffer());
  if (buf.length < 1_000_000) throw new Error(`Plik listy 2014–2020 ma tylko ${buf.length} B – zły załącznik? ${file.url}`);
  return { page: file.page, bytes: buf.length, ...(await loadProjects('projects2014', file.url, file.date, '2014-2020', rows2014(buf))) };
});

await sql.end();
