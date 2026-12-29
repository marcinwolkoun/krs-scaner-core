/**
 * Test integracyjny loaderów na prawdziwym Postgresie z migracjami i seedem.
 * Uruchamiany tylko z DATABASE_URL (np. lokalny `supabase start` lub Postgres 16
 * z supabase/tests/00_supabase_stub.sql).
 */
import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { connect } from '../src/loaders/db.js';
import { mapOdpis } from '../src/connectors/krs/mapper.js';
import { loadKrsExtract, loadKrsExtractSafely } from '../src/loaders/krs-loader.js';
import { parseFinancialStatement } from '../src/fs-parser/parse.js';
import { loadStatement } from '../src/loaders/statement-loader.js';
import { loadVatStatus } from '../src/loaders/vat-loader.js';
import { saveRawDocument } from '../src/loaders/raw-document.js';
import { sha256 } from '../src/connectors/core/with-policies.js';

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const url = process.env.DATABASE_URL;

describe.skipIf(!url)('loadery (Postgres)', () => {
  const sql = url ? connect(url) : (null as never);
  afterAll(() => sql?.end());
  const odpis = JSON.parse(fx('krs-odpis-aktualny-syntetyczny.json'));

  it('zapisuje odpis KRS: podmiot, PKD, osoby, powiązania, wpis', async () => {
    const x = mapOdpis(odpis);
    const r = await loadKrsExtract(sql, x, { asOf: '2026-12-10' });
    expect(r.created).toBe(true);
    expect(r.relationshipsAdded).toBe(6);
    const [e] = await sql`select e.name, e.teryt_voiv, p.code from entity e join pkd_code p on p.id = e.primary_pkd_id where e.id = ${r.entityId}`;
    expect(e).toMatchObject({ teryt_voiv: '14', code: '62.01.Z' });
    // odczyt bez liczby sprawozdań (starsza wersja programu) nie udaje, że są odczytane
    const other = { ...x, relationships: [], entity: { ...x.entity, krs: '0099990208', nip: null, regon: null, filings: undefined } };
    const o = await loadKrsExtract(sql, other, { asOf: '2026-12-10' });
    expect((await sql`select fs_count from entity where id = ${o.entityId}`)[0]!.fs_count).toBeNull();
    await loadKrsExtract(sql, { ...other, entity: { ...other.entity, filings: { count: 2, lastEnd: '2025-12-31', lastFiled: '2026-07-01', coveredTo: '2025-12-31' } } }, { asOf: '2026-12-10' });
    await loadKrsExtract(sql, other, { asOf: '2026-12-10' });
    expect((await sql`select fs_count, fs_covered_to::text from entity where id = ${o.entityId}`)[0]).toMatchObject({ fs_count: 2, fs_covered_to: '2025-12-31' });
    const rels = await sql`select role::text, ownership_pct::float from relationship where target_entity_id = ${r.entityId} and valid_to is null order by role, ownership_pct`;
    expect(rels.map((x) => x.role)).toEqual(expect.arrayContaining(['board_president', 'board_member', 'supervisory_board', 'proxy', 'shareholder']));
    // spółka-matka z KRS została założona jako podmiot i zakolejkowana do pobrania
    const [parent] = await sql`select e.name from entity e join etl.sync_state s on s.entity_id = e.id where e.krs = '0099990002'`;
    expect(parent).toBeDefined();
  });

  it('radzi sobie z zajętym NIP, udziałami własnymi i procentem spoza zakresu', async () => {
    const base = mapOdpis(odpis);
    const of = (krs: string, nip: string, regon: string) => ({
      ...base, relationships: [], entity: { ...base.entity, krs, nip, regon, name: `Zajęty numer ${krs}` },
    });
    // wspólnik zapisany wcześniej bez KRS: przejmujemy jego wiersz
    const [holder] = await sql`insert into entity (registry, nip, name, legal_form) values ('none', '9990000011', 'Wspólnik bez KRS', 'other') returning id`;
    const a = await loadKrsExtractSafely(sql, of('0099990101', '9990000011', '999000011'));
    expect(a.entityId).toBe(holder!.id);
    // inna spółka z tym samym NIP: zapis bez numerów
    const b = await loadKrsExtractSafely(sql, of('0099990102', '9990000011', '999000012'));
    const [eb] = await sql`select nip from entity where id = ${b.entityId}`;
    expect(eb!.nip).toBeNull();
    // udziały własne pomijamy, 250% zapisujemy bez procentu
    const c = await loadKrsExtractSafely(sql, { ...of('0099990103', '9990000013', '999000013'), relationships: [
      { role: 'shareholder', holder: { entity: { name: 'Sama w sobie', krs: '0099990103' } }, ownershipPct: 10 },
      { role: 'shareholder', holder: { entity: { name: 'Inna', krs: '0099990102' } }, ownershipPct: 250 },
    ] } as typeof base);
    const rels = await sql`select ownership_pct from relationship where target_entity_id = ${c.entityId}`;
    expect(rels.map((r) => r.ownership_pct)).toEqual([null]);
  });

  it('ponowny odpis bez zmian nic nie duplikuje, a zmiana zarządu zamyka krawędź datą', async () => {
    const again = await loadKrsExtract(sql, mapOdpis(odpis), { asOf: '2026-12-10' });
    expect(again).toMatchObject({ created: false, relationshipsAdded: 0, relationshipsClosed: 0 });

    const changed = structuredClone(odpis);
    changed.odpis.dane.dzial2.reprezentacja.sklad.pop(); // odchodzi wiceprezes
    const r = await loadKrsExtract(sql, mapOdpis(changed), { asOf: '2026-12-11' });
    expect(r.relationshipsClosed).toBe(1);
    const [closed] = await sql`select p.last_name, r.valid_to::text from relationship r join person p on p.id = r.holder_person_id
                               where r.target_entity_id = ${r.entityId} and r.valid_to is not null`;
    expect(closed).toMatchObject({ last_name: 'Kowalski-Wiśniewski', valid_to: '2026-12-11' });
    const [{ n }] = await sql<[{ n: number }]>`select count(*)::int n from person where last_name = 'Nowak' and first_name = 'Anna' and identity_key like '%8*********2'`;
    expect(n).toBe(1); // ta sama osoba jako wspólnik i prezes = jeden rekord
  });

  it('nowy wpis zapisuje, co się zmieniło, a ponowny odczyt tego samego wpisu nie', async () => {
    const base = mapOdpis(odpis);
    const no = base.lastEntry!.no!;
    const of = (o: Partial<typeof base.entity>, entry: number, relationships = base.relationships) => ({
      ...base, relationships, lastEntry: { ...base.lastEntry!, no: entry },
      entity: { ...base.entity, krs: '0099990109', nip: '9990000019', regon: '999000019', ...o },
    });
    const read = async (id: string) => (await sql`select entry_no, changes from krs_entry where entity_id = ${id} order by entry_no`).map((r) => r.changes);
    const { entityId } = await loadKrsExtract(sql, of({}, no), { asOf: '2026-12-10' });
    await loadKrsExtract(sql, of({ shareCapital: 1 }, no), { asOf: '2026-12-11' });
    expect(await read(entityId)).toEqual([null]);
    const board = base.relationships.findIndex((r) => r.role === 'board_member');
    await loadKrsExtract(sql, of({ shareCapital: 70000, name: 'Nowa nazwa' }, no + 1, base.relationships.filter((_, i) => i !== board)), { asOf: '2026-12-12' });
    await loadKrsExtract(sql, of({ shareCapital: 70000, name: 'Nowa nazwa' }, no + 2, base.relationships.filter((_, i) => i !== board)), { asOf: '2026-12-13' });
    const [, changed, same] = await read(entityId);
    expect(changed).toEqual({ name: [base.entity.name, 'Nowa nazwa'], capital: [1, 70000], board: [0, 1] });
    expect(same).toBeNull(); // np. samo złożenie sprawozdania
  });

  it('data „od” tylko dla zmian zauważonych między pobraniami', async () => {
    const krs = '0099990201';
    const base = structuredClone(odpis);
    base.odpis.naglowekA.numerKRS = krs;
    base.odpis.dane.dzial1.danePodmiotu.identyfikatory = {};
    const full = base.odpis.dane.dzial1.wspolnicySpzoo;
    base.odpis.dane.dzial1.wspolnicySpzoo = [];
    const load = (day: string) => loadKrsExtract(sql, mapOdpis(base), { asOf: day });
    const r = await load('2026-12-10');
    const starts = async () => (await sql<{ role: string; d: string | null }[]>`select role::text, valid_from::text d from relationship where target_entity_id = ${r.entityId} and valid_to is null order by created_at, role`).map((x) => [x.role, x.d]);
    expect((await starts()).every(([, d]) => d === null)).toBe(true);
    base.odpis.dane.dzial1.wspolnicySpzoo = full.slice(0, 1); // pierwsi wspólnicy: dotąd ich nie czytaliśmy
    await load('2026-12-11');
    expect((await starts()).filter(([k]) => k === 'shareholder')).toEqual([['shareholder', null]]);
    base.odpis.dane.dzial1.wspolnicySpzoo = full; // drugi wspólnik doszedł po poprzednim pobraniu
    await load('2026-12-12');
    expect((await starts()).filter(([k]) => k === 'shareholder')).toEqual([['shareholder', null], ['shareholder', '2026-12-12']]);
  });

  it('zapisuje sprawozdanie z XML, a korekta zastępuje poprzednie', async () => {
    const [{ id: entityId }] = await sql<[{ id: string }]>`select id from entity where krs = '0099990001'`;
    const xml = fx('inna-porownawczy-pln.xml');
    const body = new TextEncoder().encode(xml);
    const rawId = await saveRawDocument(sql, { source: 'rdf', kind: 'fs_xml', externalId: '0099990001:2025', contentType: 'application/xml', body, sha256: sha256(body), fetchedAt: new Date(), fromCache: false }, 'raw/rdf/0099990001/2025.xml');
    const p = parseFinancialStatement(xml);
    const first = await loadStatement(sql, entityId, p, { rawDocumentId: rawId });
    const second = await loadStatement(sql, entityId, p, { rawDocumentId: rawId });
    expect(second.superseded).toBe(first.statementId);
    const rows = await sql`select f.is_effective, f.is_correction, s.revenue::float, s.ebitda::float, r.roe::float
                           from financial_statement f join fs_summary s on s.statement_id = f.id join financial_ratio r on r.statement_id = f.id
                           where f.entity_id = ${entityId} order by f.created_at, f.is_effective`;
    expect(rows.filter((r) => r.is_effective)).toHaveLength(1);
    expect(rows.find((r) => r.is_effective)).toMatchObject({ is_correction: true, revenue: 20_000_000, ebitda: 3_000_000 });
    const [{ latest_revenue }] = await sql<[{ latest_revenue: number }]>`select latest_revenue::float from entity where id = ${entityId}`;
    expect(latest_revenue).toBe(20_000_000);
  });

  it('zapisuje status VAT i zdejmuje flagę po powrocie do rejestru', async () => {
    const [{ id: entityId }] = await sql<[{ id: string }]>`select id from entity where krs = '0099990001'`;
    const base = { nip: '9999000010', name: null, krs: null, regon: null, registrationDate: null, removalDate: null, removalBasis: null, restorationDate: null, accounts: ['61109010140000071219812874'], hasVirtualAccounts: false, mfRequestId: 'x' };
    await loadVatStatus(sql, entityId, { ...base, status: 'not_registered', asOfDate: '2026-12-01' });
    let flags = await sql`select flag::text from risk_flag where entity_id = ${entityId} and cleared_at is null`;
    expect(flags.map((f) => f.flag)).toContain('vat_not_registered');
    await loadVatStatus(sql, entityId, { ...base, status: 'active', asOfDate: '2026-12-10' });
    flags = await sql`select flag::text from risk_flag where entity_id = ${entityId} and cleared_at is null`;
    expect(flags.map((f) => f.flag)).not.toContain('vat_not_registered');
    const [{ n }] = await sql<[{ n: number }]>`select count(*)::int n from bank_account where entity_id = ${entityId}`;
    expect(n).toBe(1);
  });
});

describe.skipIf(!url)('mapy strony z bazy (Postgres)', () => {
  it('generuje indeks i pliki tylko dla indeksowalnych kart', async () => {
    const { publishSitemaps } = await import('../src/seo/publish.js');
    const { LocalDirWriter } = await import('../src/seo/storage.js');
    const { mkdtemp, readFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const sql = connect(url);
    const dir = await mkdtemp(join(tmpdir(), 'sitemaps-'));
    const out = await publishSitemaps(sql, new LocalDirWriter(dir), { baseUrl: 'https://krsscaner.pl', publicPrefix: 'https://krsscaner.pl/sitemaps' });
    expect(out[0]!.name).toBe('sitemap-index.xml');
    const spolki = await readFile(join(dir, 'sitemap-spolki-1.xml'), 'utf8');
    expect(spolki).toContain('/spolka/0099900001/kodwerk-sp-z-o-o');
    const hidden = await sql<{ path: string }[]>`select path from v_entity_seo where not indexable`;
    expect(hidden.length).toBeGreaterThan(0); // np. holdingi bez sprawozdań
    for (const h of hidden) expect(spolki).not.toContain(`<loc>https://krsscaner.pl${h.path}</loc>`);
    await sql.end();
  });
});
