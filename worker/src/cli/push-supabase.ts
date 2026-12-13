/**
 * Przenosi dane z lokalnej bazy workera do Supabase przez funkcję etl-ingest (tylko INSERT,
 * konflikty pomijane). Do użycia, gdy worker nie ma bezpośredniego połączenia z bazą docelową.
 * Spółki testowe (KRS 00999…) są pomijane. Klucze PKD są przeliczane po (wersja, kod).
 *
 *   INGEST_URL=… INGEST_TOKEN_FILE=… DATABASE_URL=<lokalna> npm run push:supabase
 */
import postgres from 'postgres';
const local = postgres(process.env.DATABASE_URL!, { max: 2 });
const URL_ = process.env.INGEST_URL ?? '';
const TOKEN = (await import('node:fs')).readFileSync(process.env.INGEST_TOKEN_FILE ?? '', 'utf8').trim();
if (!URL_) throw new Error('Ustaw INGEST_URL (https://<ref>.supabase.co/functions/v1/etl-ingest) i INGEST_TOKEN_FILE');

async function call(body: unknown) {
  for (let a = 0; ; a++) {
    const r = await fetch(URL_, { method: 'POST', headers: { 'x-ingest-token': TOKEN, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const t = await r.text();
    if (r.ok) return JSON.parse(t);
    if (a >= 3) throw new Error(`${r.status} ${t.slice(0, 500)}`);
    await new Promise((s) => setTimeout(s, 2000 * (a + 1)));
  }
}
const norm = (v: unknown): unknown => Buffer.isBuffer(v) ? '\\x' + v.toString('hex') : v instanceof Date ? v.toISOString() : v;
const clean = (r: Record<string, unknown>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, norm(v)]));

async function send(table: string, rows: Record<string, unknown>[]) {
  let batch: Record<string, unknown>[] = [], size = 0, ins = 0;
  const flush = async () => { if (!batch.length) return; const r = await call({ action: 'insert', table, rows: batch }); ins += r.inserted; batch = []; size = 0; };
  for (const r of rows) { const c = clean(r); batch.push(c); size += JSON.stringify(c).length; if (size > 3_000_000 || batch.length >= 3000) await flush(); }
  await flush();
  console.log(`${table}: ${rows.length} rows, inserted ${ins}`);
}
async function pkdMap() {
  const r = await call({ action: 'pkd_map' });
  return new Map<string, number>(r.rows.map((x: any) => [`${x.version}|${x.code}`, x.id]));
}
// local id -> key
const lp = await local`select id, version::text as version, code from pkd_code`;
const keyOf = new Map<number, string>(lp.map((x) => [x.id, `${x.version}|${x.code}`]));

for (const level of ['section', 'division', 'group', 'class', 'subclass']) {
  const remote = await pkdMap();
  const rows = await local`select * from pkd_code where level = ${level}::pkd_level`;
  await send('public.pkd_code', rows.map((r) => ({ ...r, parent_id: r.parent_id == null ? null : remote.get(keyOf.get(r.parent_id)!) ?? null })));
}
// Nazwy urzędowe w miejsce zastępczych ("Grupa 62.0"); funkcja nie rusza nazw już urzędowych.
{
  const names = await local`select version::text as version, code, name from pkd_code where name !~ '^(Sekcja|Dział|Grupa|Klasa|Podklasa) '`;
  const r = await call({ action: 'pkd_rename', rows: names });
  console.log(`pkd_code: zastąpiono nazw zastępczych ${r.renamed}`);
}
const remote = await pkdMap();
const mapPkd = (id: number | null) => id == null ? null : remote.get(keyOf.get(id)!) ?? null;

const ents = await local`select * from entity where krs is null or krs not like '00999%'`;
await send('public.entity', ents.map((r) => ({ ...r, primary_pkd_id: mapPkd(r.primary_pkd_id) })));
await send('public.entity_pkd', (await local`select * from entity_pkd`).map((r) => ({ ...r, pkd_id: mapPkd(r.pkd_id) })).filter((r) => r.pkd_id != null));
await send('public.person', await local`select * from person`);
for (const t of ['relationship', 'krs_entry', 'entity_representation', 'entity_name_history', 'entity_event', 'vat_check', 'bank_account', 'risk_flag', 'insolvency_proceeding']) {
  await send(`public.${t}`, await local.unsafe(`select * from public.${t}`));
}
await send('public.person_evidence', (await local`select * from person_evidence`).map((r) => ({ ...r, raw_document_id: null })));
await send('etl.person_alias', await local`select * from etl.person_alias`);
await send('etl.sync_state', await local`select * from etl.sync_state`);
await send('etl.krs_queue', await local`select * from etl.krs_queue`);
await local.end();
