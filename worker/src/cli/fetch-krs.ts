/**
 * Pobiera odpis KRS i (opcjonalnie) zapisuje go w bazie.
 *   npm run krs:fetch -- 0000012345            # tylko wypisuje wynik mapowania
 *   npm run krs:fetch -- 0000012345 --load     # zapis do DATABASE_URL
 * Tryb z CONNECTOR_KRS_MODE (live | record | replay | mock), domyślnie mock.
 */
import { fileURLToPath } from 'node:url';
import { krsConnector } from '../connectors/krs/connector.js';
import { MemoryStore, RedisStore } from '../connectors/core/store.js';
import { modeFromEnv, withPolicies } from '../connectors/core/with-policies.js';
import { connect } from '../loaders/db.js';
import { loadKrsExtract } from '../loaders/krs-loader.js';
import { saveRawDocument } from '../loaders/raw-document.js';

const [krs, ...flags] = process.argv.slice(2);
if (!krs) { console.error('Użycie: krs:fetch <numer KRS> [--load]'); process.exit(1); }

const store = process.env.REDIS_URL ? new RedisStore(new (await import('ioredis')).Redis(process.env.REDIS_URL)) : new MemoryStore();
const fixturesDir = fileURLToPath(new URL('../../fixtures', import.meta.url));
const krsApi = withPolicies(krsConnector, { store, fixturesDir, log: (m) => console.error(m) });
const mode = modeFromEnv('krs');
const { raws, mapped } = await krsApi.fetchAndMap({ krs }, { mode, runId: 0 });
const x = mapped[0]!;
console.log(JSON.stringify({ mode, fromCache: raws[0]!.fromCache, entity: x.entity, relationships: x.relationships.length, warnings: x.warnings }, null, 2));

if (flags.includes('--load')) {
  const sql = connect();
  await saveRawDocument(sql, raws[0]!);
  const r = await loadKrsExtract(sql, x, { source: mode === 'mock' ? 'mock' : 'krs' });
  console.log('Zapisano:', r);
  await sql.end();
}
process.exit(0);
