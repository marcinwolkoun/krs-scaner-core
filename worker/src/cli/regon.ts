/**
 * Wzbogacenie spółek danymi GUS REGON (BIR1.1).
 *   BIR_API_KEY=... npm run regon -- 0000012345 [--load]      # jedna spółka po KRS
 *   BIR_API_KEY=... npm run regon -- --all [--limit 500]       # spółki z bazy bez danych GUS
 * BIR_ENV=test używa środowiska testowego GUS (BIR_API_KEY = publiczny klucz testowy z dokumentacji GUS).
 */
import { BirClient, BIR_PROD, BIR_TEST } from '../connectors/regon/bir.js';
import { loadBirCompany } from '../loaders/regon-loader.js';
import { connect } from '../loaders/db.js';
import { normalizeKrs } from '../lib/identifiers.js';
import { sleep } from '../connectors/msig/client.js';

const key = process.env.BIR_API_KEY;
if (!key) { console.error('Brak BIR_API_KEY (klucz z GUS: https://api.stat.gov.pl/Home/RegonApi)'); process.exit(1); }
const bir = new BirClient(key, process.env.BIR_ENV === 'test' ? BIR_TEST : BIR_PROD);
const args = process.argv.slice(2);
const delay = Number(process.env.BIR_DELAY_MS ?? 500);

if (args[0] === '--all') {
  const limit = Number(args[args.indexOf('--limit') + 1] || 500);
  const sql = connect();
  const rows = await sql<{ id: string; krs: string | null; nip: string | null }[]>`
    select e.id, e.krs, e.nip from public.entity e
    where e.country = 'PL' and not exists (select 1 from public.entity_pkd p where p.entity_id = e.id and p.source = 'regon')
    order by e.latest_revenue desc nulls last limit ${limit}`;
  let ok = 0, miss = 0;
  for (const r of rows) {
    try {
      const c = await bir.legalPerson(r.nip ? { nip: r.nip } : { krs: r.krs! });
      if (c) { await loadBirCompany(sql, r.id, c); ok++; } else miss++;
    } catch (e) { console.error(r.krs ?? r.nip, (e as Error).message); }
    await sleep(delay);
  }
  console.log({ uzupelniono: ok, brakWGus: miss });
  await bir.logout(); await sql.end();
} else {
  const krs = normalizeKrs(args[0] ?? '');
  if (!krs) { console.error('Użycie: regon <KRS> [--load] | regon --all [--limit N]'); process.exit(1); }
  const c = await bir.legalPerson({ krs });
  console.log(JSON.stringify(c, null, 2));
  if (c && args.includes('--load')) {
    const sql = connect();
    const [e] = await sql<{ id: string }[]>`select id from public.entity where krs = ${krs}`;
    if (!e) throw new Error(`Brak ${krs} w bazie`);
    console.log(await loadBirCompany(sql, e.id, c));
    await sql.end();
  }
  await bir.logout();
}
