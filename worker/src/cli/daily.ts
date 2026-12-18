/**
 * Codzienny przebieg workera (cron, np. 03:00):
 *   1. biuletyn zmian KRS z wczoraj + spółki-matki -> kolejka,
 *   2. odpisy z kolejki (limit DAILY_KRS_LIMIT, domyślnie 20 000 ~ 3 h),
 *   3. ujawnianie osób z archiwum MSiG dla nowych spółek,
 *   4. Biała Lista VAT dla spółek bez świeżego statusu (limit dzienny MF),
 *   5. słownik PKD (domknięcie), agregaty branżowe za 3 ostatnie lata,
 *   6. mapy strony do Storage (gdy ustawiono SUPABASE_URL i klucz).
 * Każdy krok zapisuje się w etl.run; błąd kroku nie zatrzymuje kolejnych.
 *   npm run daily [-- --skip vat,seo]
 */
import { fileURLToPath } from 'node:url';
import { krsConnector } from '../connectors/krs/connector.js';
import { vatWhitelistConnector } from '../connectors/vat-whitelist/connector.js';
import { MemoryStore, RedisStore } from '../connectors/core/store.js';
import { modeFromEnv, QuotaExceededError, withPolicies } from '../connectors/core/with-policies.js';
import { connect } from '../loaders/db.js';
import { loadVatStatus } from '../loaders/vat-loader.js';
import { saveRawDocument } from '../loaders/raw-document.js';
import { discoverFromBulletin, discoverFromHolders, discoverRange, isoDays, processQueue } from '../pipeline/krs-sync.js';
import { revealFromMsig } from '../persons/msig-loader.js';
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

const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
await step('krs.discover', async () => ({
  bulletin: await discoverFromBulletin(sql, isoDays(yesterday, yesterday), () => undefined),
  holders: await discoverFromHolders(sql),
  // pełna baza: kolejne numery KRS (KRS_BACKFILL_PER_DAY, domyślnie 1000; 0 wyłącza)
  range: Number(process.env.KRS_BACKFILL_PER_DAY ?? 1000) > 0 ? await discoverRange(sql, Number(process.env.KRS_BACKFILL_PER_DAY ?? 1000)) : null,
}));
// Plan Free Supabase: po przekroczeniu 500 MB baza przechodzi w tryb tylko do odczytu, więc nowe spółki
// pobieramy tylko poniżej DB_SIZE_LIMIT_MB (domyślnie 450; 0 wyłącza ograniczenie).
const sizeLimitMb = Number(process.env.DB_SIZE_LIMIT_MB ?? 450);
const [{ mb }] = await sql<[{ mb: number }]>`select (pg_database_size(current_database()) / 1048576)::int as mb`;
const sizeOk = !sizeLimitMb || mb < sizeLimitMb;
if (!sizeOk) console.log(`Baza ma ${mb} MB (limit ${sizeLimitMb} MB): pomijam pobieranie nowych spółek.`);
if (sizeOk) await step('krs.queue', () => processQueue(sql, withPolicies(krsConnector, { store, fixturesDir }), {
  limit: Number(process.env.DAILY_KRS_LIMIT ?? 20000), mode: modeFromEnv('krs'),
  // zapis do bazy to wiele krótkich zapytań; więcej równoległych zapisów przy limicie 2 zapytań/s do API KRS
  concurrency: Number(process.env.KRS_CONCURRENCY ?? 2),
  maxMinutes: process.env.KRS_QUEUE_MAX_MINUTES ? Number(process.env.KRS_QUEUE_MAX_MINUTES) : undefined,
}));
// Ujawnianie osób jest wolne przez pooler (kilka zapytań na osobę), więc partiami; reszta w kolejnych przebiegach.
await step('msig.reveal', () => revealFromMsig(sql, { limit: Number(process.env.MSIG_REVEAL_LIMIT ?? 300) }));
await step('vat.check', async () => {
  const api = withPolicies(vatWhitelistConnector, { store, fixturesDir });
  const quota = Number(process.env.VAT_WHITELIST_DAILY_QUOTA ?? 90);
  const rows = await sql<{ id: string; nip: string }[]>`
    select e.id, e.nip from public.entity e
    where e.nip is not null and e.status <> 'deregistered'
      and not exists (select 1 from public.vat_check v where v.entity_id = e.id and v.checked_at > now() - interval '30 days')
    order by e.latest_revenue desc nulls last limit ${quota}`;
  let ok = 0;
  const date = new Date().toISOString().slice(0, 10);
  for (const r of rows) {
    try {
      const { raws, mapped } = await api.fetchAndMap({ nip: r.nip, date }, { mode: modeFromEnv('vat_whitelist'), runId: 0 });
      await saveRawDocument(sql, raws[0]!);
      await loadVatStatus(sql, r.id, mapped[0]!);
      ok++;
    } catch (e) { if (e instanceof QuotaExceededError) break; }
  }
  return { checked: ok, candidates: rows.length };
});
await step('pkd.aggregate', async () => {
  await sql`select public.refresh_pkd_closure()`;
  const year = new Date().getUTCFullYear();
  for (const y of [year - 3, year - 2, year - 1]) await sql`select public.compute_pkd_aggregates(${y}::smallint)`;
  return { years: [year - 3, year - 2, year - 1] };
});
await step('seo.sitemaps', async () => {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return { skipped: 'brak SUPABASE_URL/klucza' };
  const baseUrl = process.env.SITE_URL ?? 'https://krsscaner.pl';
  const files = await publishSitemaps(sql, new SupabaseStorageWriter(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, process.env.SITEMAP_BUCKET ?? 'seo'),
    { baseUrl, publicPrefix: process.env.SITEMAP_PUBLIC_PREFIX ?? `${baseUrl}/sitemaps` });
  return { files: files.length };
});
await sql.end();
process.exit(0);
