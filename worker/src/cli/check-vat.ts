/**
 * Sprawdza status VAT podmiotu w Białej Liście i (opcjonalnie) zapisuje wynik.
 *   npm run vat:check -- 5252674798 [--load]
 */
import { fileURLToPath } from 'node:url';
import { vatWhitelistConnector } from '../connectors/vat-whitelist/connector.js';
import { MemoryStore, RedisStore } from '../connectors/core/store.js';
import { modeFromEnv, withPolicies } from '../connectors/core/with-policies.js';
import { connect } from '../loaders/db.js';
import { loadVatStatus } from '../loaders/vat-loader.js';
import { saveRawDocument } from '../loaders/raw-document.js';

const [nip, ...flags] = process.argv.slice(2);
if (!nip) { console.error('Użycie: vat:check <NIP> [--load]'); process.exit(1); }
const store = process.env.REDIS_URL ? new RedisStore(new (await import('ioredis')).Redis(process.env.REDIS_URL)) : new MemoryStore();
const api = withPolicies(vatWhitelistConnector, { store, fixturesDir: fileURLToPath(new URL('../../fixtures', import.meta.url)), log: (m) => console.error(m) });
const date = new Date().toISOString().slice(0, 10);
const { raws, mapped } = await api.fetchAndMap({ nip, date }, { mode: modeFromEnv('vat_whitelist'), runId: 0 });
const v = mapped[0]!;
console.log(JSON.stringify({ ...v, accounts: `${v.accounts.length} rachunków` }, null, 2));
if (flags.includes('--load')) {
  const sql = connect();
  const [e] = await sql<{ id: string }[]>`select id from public.entity where nip = ${v.nip}`;
  if (!e) throw new Error(`Brak podmiotu z NIP ${v.nip} w bazie`);
  await saveRawDocument(sql, raws[0]!);
  await loadVatStatus(sql, e.id, v);
  console.log('Zapisano status VAT');
  await sql.end();
}
process.exit(0);
