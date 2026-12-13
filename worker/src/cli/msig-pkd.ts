/**
 * Kolejka branżowa z archiwum MSiG: przegląda numery MSiG (od najnowszych lat), wyszukuje
 * wpisy KRS z kodami PKD z wybranych działów i dodaje te spółki do kolejki pobierania odpisów
 * z wysokim priorytetem. Plików PDF nie zapisuje (tylko plik tymczasowy na czas konwersji).
 *
 *   npm run msig:pkd -- --division 56 --from-year 2025 --to-year 2010 [--max-issues 300]
 *   (MSIG_MAX_MINUTES ogranicza czas przebiegu)
 *
 * Postęp jest zapisywany per numer (etl.backfill_cursor, nazwa "msig-pkd:<działy>:<id>"),
 * więc kolejne uruchomienia kontynuują. Wymaga pdftotext (poppler-utils).
 *
 * Przy okazji (gdy jest PERSON_ID_PEPPER) zapisuje zdarzenia osób z działu wpisów KRS, ale tylko
 * dla spółek, które mamy w bazie albo w kolejce: całe archiwum nie zmieściłoby się w planie Free.
 * PESEL trafia do bazy wyłącznie jako HMAC. Postęp osób: kursor "msig-persons:<id>".
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listIssues, downloadIssue, sleep } from '../connectors/msig/client.js';
import { pdfToText } from '../persons/krs-pdf.js';
import { connect } from '../loaders/db.js';
import { enqueue } from '../pipeline/krs-sync.js';
import { msigPkdHits } from '../pipeline/msig-pkd.js';
import { parseMsigIssue } from '../persons/msig.js';
import { saveMsigIssue } from '../persons/msig-loader.js';

const args = process.argv.slice(2);
const opt = (name: string, def: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1]! : def; };
const divisions = opt('division', '56').split(',');
const fromYear = Number(opt('from-year', '2025'));
const toYear = Number(opt('to-year', '2010'));
const maxIssues = Number(opt('max-issues', '100000'));
const reason = opt('reason', divisions.includes('56') ? 'gastronomia' : `pkd ${divisions.join(',')}`);
const delay = Number(process.env.MSIG_DELAY_MS ?? 1500);
// Limit czasu (minuty): hasło etl_worker z etl-credentials jest ważne 2 h, więc przebieg kończy się wcześniej.
const deadline = Date.now() + Number(process.env.MSIG_MAX_MINUTES ?? 100000) * 60_000;
const key = `msig-pkd:${divisions.join(',')}`;

const sql = connect();
const dir = await mkdtemp(join(tmpdir(), 'msig-'));
const done = new Set((await sql<{ name: string }[]>`select name from etl.backfill_cursor where name like ${key + ':%'} or name like 'msig-persons:%'`).map((r) => r.name));
const persons = !!process.env.PERSON_ID_PEPPER && process.env.MSIG_PERSONS !== '0';
// spółki, dla których warto trzymać historię osób: w bazie albo w kolejce odpisów
const tracked = new Set(persons
  ? (await sql<{ krs: string }[]>`select krs from public.entity where krs is not null union select krs from etl.krs_queue`).map((r) => r.krs.trim())
  : []);
let issues = 0, candidates = 0, queued = 0, personEvents = 0;
try {
  for (let year = fromYear; year >= toYear && issues < maxIssues && Date.now() < deadline; year--) {
    for (const meta of (await listIssues(year)).sort((a, b) => b.id - a.id)) {
      if (issues >= maxIssues || Date.now() >= deadline) break;
      const name = `${key}:${meta.id}`;
      const personsName = `msig-persons:${meta.id}`;
      const needPkd = !done.has(name), needPersons = persons && !done.has(personsName);
      if (!needPkd && !needPersons) continue;
      const pdf = join(dir, 'n.pdf');
      await writeFile(pdf, await downloadIssue(meta.id));
      const text = await pdfToText(pdf, 'raw');
      await rm(pdf, { force: true });
      const hits = msigPkdHits(text, divisions);
      for (const h of hits) tracked.add(h.krs);
      const added = needPkd && hits.length ? await enqueue(sql, hits.map((h) => h.krs), reason, 2) : 0;
      if (needPkd) await sql`insert into etl.backfill_cursor (name, position) values (${name}, ${hits.length})
                on conflict (name) do update set position = excluded.position, updated_at = now()`;
      let saved = 0;
      if (needPersons) {
        const parsed = parseMsigIssue(text);
        saved = await saveMsigIssue(sql, meta, { ...parsed, events: parsed.events.filter((e) => tracked.has(e.krs)) });
        await sql`insert into etl.backfill_cursor (name, position) values (${personsName}, ${saved})
                  on conflict (name) do update set position = excluded.position, updated_at = now()`;
      }
      issues++; candidates += hits.length; queued += added; personEvents += saved;
      console.log(`${meta.number}: ${hits.length} spółek z PKD ${divisions.join(',')}, nowych w kolejce ${added}${needPersons ? `, zdarzeń osób ${saved}` : ''}`);
      await sleep(delay);
    }
  }
} finally {
  await rm(dir, { recursive: true, force: true });
  console.log({ issues, candidates, queued, personEvents, persons });
  await sql.end();
}
