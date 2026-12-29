/**
 * Ujawnianie osób zanonimizowanych w API KRS i przełącznik widoczności danych osobowych.
 * Wymaga DATABASE_URL (Postgres z migracjami i seedem).
 */
import { afterAll, describe, expect, it } from 'vitest';
import { connect } from '../src/loaders/db.js';
import { resolvePerson } from '../src/loaders/identity.js';
import { revealPerson } from '../src/persons/reveal.js';
import { discoverNewest, discoverRange } from '../src/pipeline/krs-sync.js';

const url = process.env.DATABASE_URL;
process.env.PERSON_ID_PEPPER ??= 'test-pepper';

describe.skipIf(!url)('dane osób (Postgres)', () => {
  const sql = url ? connect(url) : (null as never);
  afterAll(async () => { await sql?.end(); });

  const masked = { firstName: 'J**', secondNames: null, lastName: 'K*******', peselMasked: '8**********', anonymized: true };
  let entityId = '';
  let anonId = '';

  it('scala osobę zanonimizowaną z danymi z podpisu i zapamiętuje alias', async () => {
    const [e] = await sql<[{ id: string }]>`select id from public.entity where krs = '0099900001'`;
    entityId = e.id;
    anonId = (await resolvePerson(sql, masked, '0099900001')).id;
    await sql`insert into public.relationship (target_entity_id, holder_person_id, role, function_title, source, valid_from)
              values (${entityId}, ${anonId}, 'board_member', 'CZŁONEK ZARZĄDU', 'krs', '2024-01-01')`;

    // nie pasuje: inna długość nazwiska
    const miss = await revealPerson(sql, entityId, { firstName: 'Jan', lastName: 'Kowal', pesel: '86010112345' },
      { kind: 'fs_signature', source: 'rdf' });
    expect(miss.action).toBe('unmatched');

    const r = await revealPerson(sql, entityId, { firstName: 'Jan', lastName: 'Kowalski', pesel: '85020312345' },
      { kind: 'fs_signature', source: 'rdf', observedOn: '2025-06-20' });
    expect(r.action).toBe('merged');
    const [rel] = await sql<[{ holder_person_id: string }]>`
      select holder_person_id from public.relationship where target_entity_id = ${entityId} and function_title = 'CZŁONEK ZARZĄDU' and source = 'krs'`;
    expect(rel.holder_person_id).toBe(r.personId);
    const [p] = await sql<[{ first_name: string; last_name: string; pesel_hmac: Buffer | null }]>`
      select first_name, last_name, pesel_hmac from public.person where id = ${r.personId}`;
    expect([p.first_name, p.last_name]).toEqual(['Jan', 'Kowalski']);
    expect(p.pesel_hmac).not.toBeNull();
    const [{ n }] = await sql<[{ n: number }]>`select count(*)::int n from public.person where id = ${anonId}`;
    expect(n).toBe(0);

    // kolejna synchronizacja API KRS trafia w tę samą osobę
    expect((await resolvePerson(sql, masked, '0099900001')).id).toBe(r.personId);
    // ponowne ujawnienie tymi samymi danymi nie tworzy duplikatu
    expect((await revealPerson(sql, entityId, { firstName: 'Jan', lastName: 'Kowalski', pesel: '85020312345' },
      { kind: 'krs_odpis_pdf', source: 'manual' })).action).toBe('matched');
    const [{ ev }] = await sql<[{ ev: number }]>`select count(*)::int ev from public.person_evidence where person_id = ${r.personId}`;
    expect(ev).toBe(2);
  });

  const asAnon = <T>(fn: (tx: typeof sql) => Promise<T>) =>
    sql.begin(async (tx) => { await tx`set local role anon`; return fn(tx as unknown as typeof sql); }) as Promise<T>;

  it('domyślnie frontend widzi tylko fikcyjne osoby z seeda', async () => {
    const seen = await asAnon((tx) => tx<{ data_origin: string }[]>`select distinct data_origin from public.person`);
    expect(seen.map((s) => s.data_origin)).toEqual(['mock']);
    const rels = await asAnon((tx) => tx<{ n: number }[]>`
      select count(*)::int n from public.relationship where target_entity_id = ${entityId} and source = 'krs'`);
    expect(rels[0]!.n).toBe(0);
    await expect(asAnon((tx) => tx`select 1 from public.person_evidence`)).rejects.toThrow(/permission denied/);
  });

  it("po przełączeniu na 'all' widać prawdziwe osoby", async () => {
    await sql`update etl.app_setting set value = 'all' where key = 'person_visibility'`;
    const rels = await asAnon((tx) => tx<{ n: number }[]>`
      select count(*)::int n from public.relationship where target_entity_id = ${entityId} and source = 'krs'`);
    expect(rels[0]!.n).toBe(1);
    await sql`update etl.app_setting set value = 'mock_only' where key = 'person_visibility'`;
  });

  it('purge usuwa prawdziwe osoby i ich powiązania, zostawia fikcyjne', async () => {
    const [{ mock }] = await sql<[{ mock: number }]>`select count(*)::int mock from public.person where data_origin = 'mock'`;
    const [{ res }] = await sql<[{ res: { persons: number } }]>`select etl.purge_person_data() as res`;
    expect(res.persons).toBeGreaterThan(0);
    const [{ left }] = await sql<[{ left: number }]>`select count(*)::int left from public.person where data_origin = 'registry'`;
    expect(left).toBe(0);
    const [{ m2 }] = await sql<[{ m2: number }]>`select count(*)::int m2 from public.person where data_origin = 'mock'`;
    expect(m2).toBe(mock);
    const [{ a }] = await sql<[{ a: number }]>`select count(*)::int a from etl.person_alias`;
    expect(a).toBe(0);
  });
});

describe.skipIf(!url)('MSiG: zdarzenia osób i ujawnianie (Postgres)', () => {
  const sql = url ? connect(url) : (null as never);
  afterAll(async () => { await sql?.end(); });

  it('zapisuje zdarzenia bez PESEL i scala osobę przez wariant nazwiska z dywizem', async () => {
    const { readFileSync } = await import('node:fs');
    const { parseMsigIssue } = await import('../src/persons/msig.js');
    const { saveMsigIssue, revealFromMsig } = await import('../src/persons/msig-loader.js');
    const raw = readFileSync(new URL('./fixtures/msig/numer-syntetyczny-raw.txt', import.meta.url), 'utf8');
    const n = await saveMsigIssue(sql, { id: 1, number: '1/2025', date: '2025-01-02', sizeKb: 1 }, parseMsigIssue(raw));
    expect(n).toBe(6);
    const cols = await sql`select column_name from information_schema.columns where table_schema='etl' and table_name='msig_person_event'`;
    expect(cols.map((c) => c.column_name)).not.toContain('pesel');

    // spółka z seeda dostaje zanonimizowaną prezes "A*** Z********-N****" z API KRS
    const [e] = await sql<[{ id: string }]>`select id from public.entity where krs = '0099900001'`;
    const anon = await resolvePerson(sql, { firstName: 'A***', secondNames: 'M********', lastName: 'Z********-N****', peselMasked: '8**********', anonymized: true }, '0099900001');
    await sql`insert into public.relationship (target_entity_id, holder_person_id, role, function_title, source, valid_from)
              values (${e.id}, ${anon.id}, 'board_president', 'PREZES ZARZĄDU', 'krs', '2024-12-17')`;

    const stats = await revealFromMsig(sql, { krs: '0099900001' });
    expect(stats.merged).toBe(1);
    const [p] = await sql<[{ last_name: string; has_hmac: boolean }]>`
      select p.last_name, p.pesel_hmac is not null as has_hmac from public.relationship r join public.person p on p.id = r.holder_person_id
      where r.target_entity_id = ${e.id} and r.source = 'krs' and r.role = 'board_president'`;
    expect(p).toEqual({ last_name: 'Zielińska-Nowak', has_hmac: true });
  });
});

describe.skipIf(!url)('MSiG: nazwiska wspólników partiami (Postgres)', () => {
  const sql = url ? connect(url) : (null as never);
  afterAll(async () => { await sql?.end(); });
  const A = '0099900001', B = '0099900002';
  const pesel = (d: number, tail: string) => `${d}${'0'.repeat(9 - tail.length)}${tail}1`.slice(0, 11).padEnd(11, '7');
  const event = (krs: string, position: number, first: string, last: string, p: string | null, extra: object = {}) => ({
    position, krs, entryNo: 1, entryDate: '2020-05-05', op: 'add' as const, role: 'shareholder' as const, functionTitle: null,
    firstName: first, secondNames: null, lastName: last, lastNameAlt: null, pesel: p, ...extra });
  const holder = async (krs: string, first: string, last: string, digit: string) => {
    const [e] = await sql<[{ id: string }]>`select id from public.entity where krs = ${krs}`;
    const p = await resolvePerson(sql, { firstName: first, secondNames: null, lastName: last, peselMasked: `${digit}**********`, anonymized: true }, krs);
    await sql`insert into public.relationship (target_entity_id, holder_person_id, role, source) values (${e.id}, ${p.id}, 'shareholder', 'krs')`;
    return p.id;
  };
  const names = async (krs: string) => (await sql<{ n: string; id: string }[]>`
    select p.first_name || ' ' || p.last_name as n, p.id from public.relationship r join public.person p on p.id = r.holder_person_id
    join public.entity e on e.id = r.target_entity_id where e.krs = ${krs} and r.role = 'shareholder' and r.source = 'krs' order by 1`);

  it('łączy jedną osobę w dwóch spółkach, a niejednoznacznych nie odgaduje', async () => {
    const { saveShareholders, nameShareholders } = await import('../src/persons/shareholder-names.js');
    const jan = pesel(8, '12');
    await holder(A, 'J**', 'T********', '8');
    await holder(B, 'J**', 'T********', '8');
    await holder(B, 'E**', 'W****-N****', '7');
    await holder(B, 'O***', 'Z*****', '9'); // dwie osoby z archiwum pasują do tej maski
    await holder(B, 'A**', 'K*** N***', '6'); // spacja w masce nie może zastąpić litery
    const meta = { id: 900001, number: '1/2020', date: '2020-05-10', sizeKb: 1 };
    const events = [
      event(A, 1, 'Jan', 'Testowski', jan), event(A, 1, 'Jan', 'Testowski', jan, { op: 'remove' }), // zmiana udziałów w jednym wpisie
      event(B, 2, 'Jan', 'Testowski', jan),
      event(B, 2, 'Ewa', 'Wzorowanowak', pesel(7, '34'), { lastNameAlt: 'Wzoro-Nowak' }),
      event(B, 2, 'Olga', 'Zebrak', pesel(9, '56')), event(B, 2, 'Olaf', 'Zubrak', pesel(9, '78')),
      event(B, 2, 'Ada', 'Kowalnow', pesel(6, '90')),
      event('0099999999', 3, 'Iga', 'Obca', null), event(B, 2, 'Jan', 'Testowski', jan, { role: 'board_member' }),
    ];
    const parsed = { entries: 3, events, warnings: [] };
    expect(await saveShareholders(sql, meta, parsed, new Set(['0099999999']))).toBe(7);
    expect(await saveShareholders(sql, meta, parsed, new Set())).toBe(1); // ponowne czytanie dopisuje tylko brakujące
    const r = await nameShareholders(sql, { batch: 1, maxMinutes: 1 });
    expect(r).toMatchObject({ people: 3, named: 2, joined: 1, conflicts: 0 });
    const a = await names(A), b = await names(B);
    expect(a.find((x) => x.n === 'Jan Testowski')!.id).toBe(b.find((x) => x.n === 'Jan Testowski')!.id);
    expect(b.map((x) => x.n)).toEqual(expect.arrayContaining(['Ewa Wzoro-Nowak', 'O*** Z*****', 'A** K*** N***']));
    // następny odpis z KRS trafia w te same osoby, a drugi przebieg niczego nie zmienia
    expect((await resolvePerson(sql, { firstName: 'J**', secondNames: null, lastName: 'T********', peselMasked: '8**********', anonymized: true }, B)).id).toBe(a.find((x) => x.n === 'Jan Testowski')!.id);
    expect((await nameShareholders(sql, { maxMinutes: 1 })).people).toBe(0);
    const [w] = await sql<[{ j: { items: { status: string; name: string | null; source: { monitor: string } | null }[] } }]>`select public.web_company_shareholders(${A}) as j`;
    expect(w.j.items.find((i) => i.name === 'Jan Testowski')).toMatchObject({ status: 'named', source: { monitor: '1/2020' } });
  });
});

describe.skipIf(!url)('funkcje API i kolejka (Postgres)', () => {
  const sql = url ? connect(url) : (null as never);
  afterAll(async () => { await sql?.end(); });
  const asAnon = <T>(fn: (tx: typeof sql) => Promise<T>) =>
    sql.begin(async (tx) => { await tx`set local role anon`; return fn(tx as unknown as typeof sql); }) as Promise<T>;

  it('profil spółki, porównanie, wycena i kanał zmian działają dla anon', async () => {
    const [{ p }] = await asAnon((tx) => tx<[{ p: Record<string, any> }]>`select public.company_profile('99900001') as p`);
    expect(p.entity.krs).toBe('0099900001');
    expect(p.seo.indexable).toBe(true);
    expect(p.financials.length).toBeGreaterThan(2);
    const [{ c }] = await asAnon((tx) => tx<[{ c: Record<string, any> }]>`select public.peer_comparison(id) as c from public.entity where krs = '0099900001'`);
    expect(c.peers.length).toBeGreaterThan(0);
    const [{ v }] = await asAnon((tx) => tx<[{ v: Record<string, any> }]>`select public.valuation_inputs(id) as v from public.entity where krs = '0099900001'`);
    expect(v.base_year).toBeGreaterThan(2020);
    expect(v.sector_multiples.ev_ebitda).toBeGreaterThan(0);
    const ch = await asAnon((tx) => tx`select * from public.recent_changes(5)`);
    expect(ch.length).toBeGreaterThan(0);
  });
  it('kolejka KRS: deduplikacja i podbicie priorytetu', async () => {
    const [{ a }] = await sql<[{ a: number }]>`select etl.enqueue_krs(array['123','0000000123','124'], 'test', 5::smallint) as a`;
    expect(a).toBe(2);
    await sql`select etl.enqueue_krs(array['124'], 'biuletyn', 1::smallint)`;
    const [{ priority }] = await sql<[{ priority: number }]>`select priority from etl.krs_queue where krs = '0000000124'`;
    expect(priority).toBe(1);
    await sql`delete from etl.krs_queue where reason in ('test','biuletyn')`;
  });

  it('przejście po numerach KRS: kursor idzie dalej i pomija numery już w kolejce', async () => {
    await sql`delete from etl.backfill_cursor where name = 'krs'`;
    await sql`select etl.enqueue_krs(array['3'], 'biuletyn', 1::smallint)`;
    expect(await discoverRange(sql, 5)).toEqual({ from: 1, to: 5, added: 4 });
    expect(await discoverRange(sql, 5)).toEqual({ from: 6, to: 10, added: 5 });
    const [{ prio }] = await sql<[{ prio: number }]>`select priority as prio from etl.krs_queue where krs = '0000000003'`;
    expect(prio).toBe(1);
    await sql`delete from etl.krs_queue where reason in ('zakres','biuletyn') and krs <= '0000000010'`;
    await sql`delete from etl.backfill_cursor where name = 'krs'`;
  });

  it('zakres od najnowszych numerów schodzi do kursora rosnącego i się zatrzymuje', async () => {
    await sql`insert into etl.backfill_cursor (name, position) values ('krs', 100), ('krs-od-najnowszych', 111)
              on conflict (name) do update set position = excluded.position`;
    await sql`select etl.enqueue_krs(array['108'], 'biuletyn', 1::smallint)`;
    expect(await discoverNewest(sql, 6)).toEqual({ from: 105, to: 110, added: 5 });
    expect(await discoverNewest(sql, 6)).toEqual({ from: 101, to: 104, added: 4 });
    expect((await discoverNewest(sql, 6)).added).toBe(0);
    const rows = await sql<{ krs: string }[]>`select krs from etl.krs_queue where priority = 7 order by krs`;
    expect(rows).toHaveLength(9);
    await sql`delete from etl.krs_queue where krs between '0000000101' and '0000000110'`;
    await sql`delete from etl.backfill_cursor where name like 'krs%'`;
  });
});
