/**
 * Codzienny przebieg workera (cron, np. 03:00):
 *   1. biuletyn zmian KRS z wczoraj + spółki-matki -> kolejka,
 *   2. równolegle, bo czekają na różne źródła:
 *        odpisy z kolejki (limit DAILY_KRS_LIMIT), po nich skróty historii z odpisów pełnych (do KRS_TOTAL_MINUTES),
 *        ujawnianie osób z archiwum MSiG dla nowych spółek,
 *        Biała Lista VAT dla spółek bez świeżego statusu (limit dzienny MF),
 *   3. słownik PKD (domknięcie), agregaty branżowe za 3 ostatnie lata,
 *   4. mapy strony do Storage (gdy ustawiono SUPABASE_URL i klucz).
 * Każdy krok zapisuje się w etl.run; błąd kroku nie zatrzymuje kolejnych.
 *   npm run daily [-- --skip vat,seo]
 */
import { fileURLToPath } from 'node:url';
import { krsConnector } from '../connectors/krs/connector.js';
import { VAT_BATCH_SIZE, vatWhitelistBatchConnector } from '../connectors/vat-whitelist/connector.js';
import { MemoryStore, RedisStore } from '../connectors/core/store.js';
import { modeFromEnv, QuotaExceededError, withPolicies } from '../connectors/core/with-policies.js';
import { connect } from '../loaders/db.js';
import { loadVatStatus } from '../loaders/vat-loader.js';
import { saveRawDocument } from '../loaders/raw-document.js';
import { discoverFromBulletin, discoverFromHolders, discoverNewest, isoDays, processQueue, rangeTopUp } from '../pipeline/krs-sync.js';
import { syncHistory } from '../pipeline/krs-history.js';
import { revealFromMsig } from '../persons/msig-loader.js';
import { nameShareholders } from '../persons/shareholder-names.js';
import { publishSitemaps } from '../seo/publish.js';
import { SupabaseStorageWriter } from '../seo/storage.js';

const skip = new Set((process.argv[process.argv.indexOf('--skip') + 1] ?? '').split(',').filter(Boolean));
const sql = connect();
const store = process.env.REDIS_URL ? new RedisStore(new (await import('ioredis')).Redis(process.env.REDIS_URL)) : new MemoryStore();
const fixturesDir = fileURLToPath(new URL('../../fixtures', import.meta.url));

async function step(job: string, fn: () => Promise<unknown>) {
  if (skip.has(job.split('.')[0]!)) return;
  const [run] = await sql<[{ id: number }]>`insert into etl.run (job) values (${job}) returning id`;
  try {
    const stats = await fn();
    await sql`update etl.run set finished_at = now(), status = 'ok', stats = ${sql.json((stats ?? {}) as never)} where id = ${run.id}`;
    console.log(job, stats);
  } catch (e) {
    await sql`update etl.run set finished_at = now(), status = 'failed', error = ${(e as Error).message} where id = ${run.id}`;
    console.error(job, 'BŁĄD', (e as Error).message);
  }
}

// Progi rozmiaru bazy; domyślne są dla planu Free (500 MB). Plan Pro ma dysk 8 GB razem z dziennikiem WAL
// (do 4 GB przy dużych zapisach), a powyżej 90% dysk powiększa się za dopłatą – wartości dla Pro ustawia workflow.
//   < DB_SIZE_LIMIT_MB (450): pełny przebieg, także nowe spółki;
//   < DB_HARD_LIMIT_MB (480): tylko aktualizacja spółek, które już są w bazie (wpisy z biuletynu), i Biała Lista VAT;
//   powyżej: nic, co dopisuje dane. 0 wyłącza dany próg.
const sizeLimitMb = Number(process.env.DB_SIZE_LIMIT_MB ?? 450);
const hardLimitMb = Number(process.env.DB_HARD_LIMIT_MB ?? 480);
const [{ mb }] = await sql<[{ mb: number }]>`select (pg_database_size(current_database()) / 1048576)::int as mb`;
const sizeOk = !sizeLimitMb || mb < sizeLimitMb;
const hardOk = !hardLimitMb || mb < hardLimitMb;
if (!sizeOk) console.log(`Baza ma ${mb} MB (limit ${sizeLimitMb} MB): bez nowych spółek${hardOk ? ', aktualizuję tylko istniejące' : ` i bez aktualizacji (twardy limit ${hardLimitMb} MB)`}.`);

// Numery z całego KRS: przy KRS_RANGE_TARGET dopełniamy kolejkę do tej liczby, inaczej stała porcja na przebieg.
const rangeCount = async () => (process.env.KRS_RANGE_TARGET
  ? rangeTopUp(sql, Number(process.env.KRS_RANGE_TARGET))
  : Number(process.env.KRS_BACKFILL_PER_DAY ?? 1000));

const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
await step('krs.discover', async () => ({
  bulletin: await discoverFromBulletin(sql, isoDays(yesterday, yesterday), () => undefined),
  holders: sizeOk ? await discoverFromHolders(sql) : null,
  // pełna baza: kolejne numery KRS (KRS_RANGE_TARGET albo KRS_BACKFILL_PER_DAY, domyślnie 1000; 0 wyłącza)
  range: await (async () => {
    const n = sizeOk ? await rangeCount() : 0;
    return n > 0 ? discoverNewest(sql, n) : null;
  })(),
  dbMb: mb,
}));
const krsApi = withPolicies(krsConnector, { store, fixturesDir }); // wspólny limit zapytań kolejki i historii
const started = Date.now();
const krsSteps = async () => {
if (hardOk) await step(sizeOk ? 'krs.queue' : 'krs.queue.existing', () => processQueue(sql, krsApi, {
  limit: Number(process.env.DAILY_KRS_LIMIT ?? 20000), mode: modeFromEnv('krs'),
  // zapis do bazy to wiele krótkich zapytań; więcej równoległych zapisów przy limicie 2 zapytań/s do API KRS
  concurrency: Number(process.env.KRS_CONCURRENCY ?? 2),
  maxMinutes: process.env.KRS_QUEUE_MAX_MINUTES ? Number(process.env.KRS_QUEUE_MAX_MINUTES) : undefined,
  onlyExisting: !sizeOk,
}));
// Historia bierze czas, który został po kolejce; gdy kolejka się opróżni, dostaje cały przebieg.
if (sizeOk && process.env.KRS_TOTAL_MINUTES) await step('krs.history', () => syncHistory(sql, krsApi, {
  limit: Number(process.env.KRS_HISTORY_LIMIT ?? 20000), mode: modeFromEnv('krs'), until: started + Number(process.env.KRS_TOTAL_MINUTES) * 60_000,
}));
};
// Ujawnianie osób jest wolne przez pooler (kilka zapytań na osobę), więc partiami; reszta w kolejnych przebiegach.
// Wspólnicy (jedyne nazwiska widoczne na stronie) idą najpierw i partiami, reszta ról pojedynczo.
const revealStep = async () => {
if (hardOk) await step('msig.names', () => nameShareholders(sql, { maxMinutes: Number(process.env.MSIG_NAMES_MAX_MINUTES ?? 40) }));
await step('msig.reveal', () => revealFromMsig(sql, {
  skipShareholders: true,
  limit: Number(process.env.MSIG_REVEAL_LIMIT ?? 300), maxMinutes: Number(process.env.MSIG_REVEAL_MAX_MINUTES ?? 60),
  concurrency: Number(process.env.MSIG_REVEAL_CONCURRENCY ?? 1),
}));
};
// Biała Lista VAT: raz na dobę (UTC), paczkami po 30 NIP w jednym zapytaniu (limit MF liczy zapytania).
const vatStep = async () => { if (hardOk) await step('vat.check', async () => {
  const [done] = await sql<{ n: number }[]>`
    select count(*)::int as n from etl.run
    where job = 'vat.check' and status = 'ok' and started_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'
      and coalesce((stats->>'checked')::int, 0) > 0`;
  if (done!.n > 0) return { skipped: 'już dziś sprawdzono' };
  const api = withPolicies(vatWhitelistBatchConnector, { store, fixturesDir });
  const quota = Number(process.env.VAT_WHITELIST_DAILY_QUOTA ?? 90);
  const rows = await sql<{ id: string; nip: string }[]>`
    select e.id, e.nip from public.entity e
    where e.nip is not null and e.status <> 'deregistered'
      and not exists (select 1 from public.vat_check v where v.entity_id = e.id and v.checked_at > now() - interval '30 days')
    order by e.latest_revenue desc nulls last limit ${quota * VAT_BATCH_SIZE}`;
  const idByNip = new Map(rows.map((r) => [r.nip.trim(), r.id]));
  let ok = 0, failedBatches = 0, requests = 0;
  const date = new Date().toISOString().slice(0, 10);
  // Limit czasu kroku: zapis jednej spółki to kilka zapytań przez pooler (runner w USA), ~2 s; bez limitu
  // 2700 spółek nie mieściło się w timeout-minutes i przebieg kończył się „cancelled” bez odświeżenia strony.
  const deadline = Date.now() + Number(process.env.VAT_MAX_MINUTES ?? 12) * 60_000;
  const LOAD_CONCURRENCY = 6;
  for (let i = 0; i < rows.length && Date.now() < deadline; i += VAT_BATCH_SIZE) {
    const chunk = rows.slice(i, i + VAT_BATCH_SIZE).map((r) => r.nip.trim());
    try {
      requests++;
      const { raws, mapped } = await api.fetchAndMap({ nips: chunk, date }, { mode: modeFromEnv('vat_whitelist'), runId: 0 });
      await saveRawDocument(sql, raws[0]!);
      const todo = mapped[0]!.filter((v) => idByNip.has(v.nip));
      for (let j = 0; j < todo.length; j += LOAD_CONCURRENCY) {
        await Promise.all(todo.slice(j, j + LOAD_CONCURRENCY).map(async (v) => { await loadVatStatus(sql, idByNip.get(v.nip)!, v); ok++; }));
      }
    } catch (e) {
      if (e instanceof QuotaExceededError) break;
      failedBatches++;
      console.error('vat.check paczka', (e as Error).message);
    }
  }
  return { checked: ok, candidates: rows.length, requests, failedBatches };
}); };
await Promise.all([krsSteps(), revealStep(), vatStep()]);
await step('pkd.aggregate', async () => {
  await sql`select public.refresh_pkd_closure()`;
  const year = new Date().getUTCFullYear();
  for (const y of [year - 3, year - 2, year - 1]) await sql`select public.compute_pkd_aggregates(${y}::smallint)`;
  return { years: [year - 3, year - 2, year - 1] };
});
// Kontrola wrażliwych danych w całej bazie, raz na dobę; trafienie kończy przebieg błędem (mail z GitHuba), dane strony i tak się odświeżają.
await step('privacy.scan', async () => {
  const [done] = await sql<{ n: number }[]>`select count(*)::int as n from etl.run where job = 'privacy.scan' and status = 'ok' and started_at > now() - interval '20 hours' and stats ? 'places'`;
  if (done!.n > 0) return { skipped: 'już dziś sprawdzono' };
  const places = await sql.begin(async (tx) => {
    await tx`select set_config('statement_timeout', '15min', true)`;
    return tx<{ place: string; hits: number }[]>`select place, hits::int from etl.privacy_scan()`;
  });
  if (places.length) process.exitCode = 1;
  for (const p of places) console.error(`::error::Możliwe numery PESEL w bazie: ${p.place}, wierszy ${p.hits}`);
  return { places: places.map((p) => `${p.place}: ${p.hits}`) };
});
await step('seo.sitemaps', async () => {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return { skipped: 'brak SUPABASE_URL/klucza' };
  const baseUrl = process.env.SITE_URL ?? 'https://krsscaner.pl';
  const files = await publishSitemaps(sql, new SupabaseStorageWriter(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, process.env.SITEMAP_BUCKET ?? 'seo'),
    { baseUrl, publicPrefix: process.env.SITEMAP_PUBLIC_PREFIX ?? `${baseUrl}/sitemaps` });
  return { files: files.length };
});
await sql.end();
process.exit(process.exitCode ?? 0);
