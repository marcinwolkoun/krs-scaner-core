/**
 * Masowe zasilanie spółkami z API KRS.
 *   npm run krs:sync -- discover --days 7            # biuletyn zmian z ostatnich 7 dni
 *   npm run krs:sync -- discover --from 2026-01-01 --to 2026-12-12
 *   npm run krs:sync -- discover --msig              # numery z archiwum Monitora Sądowego
 *   npm run krs:sync -- discover --holders           # spółki-matki z powiązań
 *   npm run krs:sync -- process --limit 1000         # pobiera odpisy z kolejki
 *   npm run krs:sync -- status
 */
import { fileURLToPath } from 'node:url';
import { krsConnector } from '../connectors/krs/connector.js';
import { MemoryStore, RedisStore } from '../connectors/core/store.js';
import { modeFromEnv, withPolicies } from '../connectors/core/with-policies.js';
import { connect } from '../loaders/db.js';
import { discoverFromBulletin, discoverFromHolders, discoverFromMsig, isoDays, processQueue } from '../pipeline/krs-sync.js';

const [cmd, ...rest] = process.argv.slice(2);
const opt = (n: string) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : undefined; };
const sql = connect();

if (cmd === 'discover') {
  if (rest.includes('--msig')) console.log('MSiG:', await discoverFromMsig(sql));
  if (rest.includes('--holders')) console.log('wspólnicy:', await discoverFromHolders(sql));
  const days = opt('days'), from = opt('from'), to = opt('to');
  if (days || from) {
    const end = to ?? new Date(Date.now() - 864e5).toISOString().slice(0, 10);
    const start = from ?? new Date(Date.now() - Number(days) * 864e5).toISOString().slice(0, 10);
    console.log('biuletyn, nowe w kolejce:', await discoverFromBulletin(sql, isoDays(start, end)));
  }
} else if (cmd === 'process') {
  const store = process.env.REDIS_URL ? new RedisStore(new (await import('ioredis')).Redis(process.env.REDIS_URL)) : new MemoryStore();
  const fixturesDir = fileURLToPath(new URL('../../fixtures', import.meta.url));
  const api = withPolicies(krsConnector, { store, fixturesDir });
  const mode = modeFromEnv('krs');
  const limit = Number(opt('limit') ?? 500);
  const [run] = await sql<[{ id: number }]>`insert into etl.run (job) values ('krs.queue') returning id`;
  const stats = await processQueue(sql, api, { limit, mode, log: (m) => console.error(m) });
  await sql`update etl.run set finished_at = now(), status = ${stats.failed ? 'partial' : 'ok'}, stats = ${sql.json(stats as never)} where id = ${run.id}`;
  console.log(stats);
} else if (cmd === 'status') {
  console.table(await sql`
    select priority, count(*) filter (where done_at is null) as czeka, count(*) filter (where done_at is not null and last_error is null) as gotowe,
           count(*) filter (where last_error is not null) as bledy
    from etl.krs_queue group by priority order by priority`);
} else {
  console.error('Użycie: krs:sync discover|process|status');
}
await sql.end();
process.exit(0);
