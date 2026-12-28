import { readFileSync } from 'node:fs';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mapOdpis } from '../src/connectors/krs/mapper.js';
import { vatWhitelistBatchConnector, vatWhitelistConnector } from '../src/connectors/vat-whitelist/connector.js';
import { MemoryStore } from '../src/connectors/core/store.js';
import { CircuitOpenError, QuotaExceededError, FixtureMissingError, sha256, withPolicies } from '../src/connectors/core/with-policies.js';
import { HttpError } from '../src/connectors/core/http.js';
import type { Connector, RawFetch } from '../src/connectors/core/types.js';
import { isValidNip, isValidRegon } from '../src/lib/identifiers.js';
import { parseSharesText, parsePlAmount } from '../src/lib/pl.js';

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');

describe('mapper odpisu KRS', () => {
  const x = mapOdpis(JSON.parse(fx('krs-odpis-aktualny-syntetyczny.json')));
  it('mapuje dane podmiotu', () => {
    expect(x.entity).toMatchObject({
      krs: '0099990001', nip: '9999000010', regon: '999900017', legalForm: 'sp_zoo', status: 'active',
      registeredAt: '2015-03-05', shareCapital: 50000,
    });
    expect(x.entity.address).toMatchObject({ voivodeship: 'mazowieckie', terytVoiv: '14', postalCode: '00-001' });
    expect(x.entity.pkd?.map(({ name: _n, ...p }) => p)).toEqual([
      { version: '2007', code: '62.01.Z', isPrimary: true },
      { version: '2007', code: '62.02.Z', isPrimary: false },
    ]);
    expect(x.entity.pkd?.[0]?.name).toBeTruthy(); // oficjalna nazwa z odpisu zasila słownik PKD
  });
  it('mapuje wspólników z udziałem procentowym (osoba i spółka)', () => {
    const sh = x.relationships.filter((r) => r.role === 'shareholder');
    expect(sh).toHaveLength(2);
    expect(sh[0]).toMatchObject({ ownershipPct: 60, sharesCount: 600, sharesValue: 30000 });
    expect(sh[0]!.holder).toEqual({ person: { firstName: 'Anna', secondNames: 'Maria', lastName: 'Nowak', pesel: null, peselMasked: '8*********2', anonymized: false } });
    expect(sh[1]).toMatchObject({ ownershipPct: 40, holder: { entity: { krs: '0099990002', regon: '999900023' } } });
  });
  it('rozróżnia prezesa, wiceprezesa, RN i prokurenta', () => {
    const roles = x.relationships.filter((r) => 'person' in r.holder).map((r) => `${r.role}:${'person' in r.holder ? r.holder.person.lastName : ''}`);
    expect(roles).toEqual(expect.arrayContaining(['board_president:Nowak', 'board_member:Kowalski-Wiśniewski', 'supervisory_board:Zielińska', 'proxy:Lewandowski']));
    expect(x.representation?.bodyName).toBe('ZARZĄD');
    expect(x.lastEntry).toMatchObject({ no: 14, date: '2026-06-21' });
  });
});

describe('mapper odpisu KRS – prawdziwe odpowiedzi API (nagrane 10.12.2026)', () => {
  const partnership = (forma: string, dzial1: object) => mapOdpis({ odpis: { naglowekA: { rejestr: 'RejP', numerKRS: '0099990009' }, dane: { dzial1: { danePodmiotu: { nazwa: 'GAMA  TEST\nSPÓŁKA', formaPrawna: forma }, ...dzial1 } } } });
  const os = (n: string) => ({ nazwisko: { nazwiskoICzlon: `${n}******` }, imiona: { imie: 'J***' }, identyfikator: { pesel: '8**********' } });

  it('oddział zagranicznego przedsiębiorcy: nazwa, polski adres i osoby reprezentujące', () => {
    const x = mapOdpis({ odpis: { naglowekA: { rejestr: 'RejP', numerKRS: '0099990008' }, dane: {
      dzial1: {
        danePodmiotuZagranicznego: { nazwa: 'OMEGA TEST ODDZIAŁ W POLSCE', formaPrawna: 'ODDZIAŁ ZAGRANICZNEGO PRZEDSIĘBIORCY', identyfikatory: {} },
        siedzibaIAdresPodmiotuZagranicznego: { siedziba: { kraj: 'POLSKA', wojewodztwo: 'MAZOWIECKIE', miejscowosc: 'WARSZAWA' }, adres: { ulica: 'UL. TESTOWA', nrDomu: '1', miejscowosc: 'WARSZAWA', kodPocztowy: '00-001', kraj: 'POLSKA' }, siedzibaIAdresZakladuGlownego: { kraj: 'FRANCJA', miejscowosc: 'PARYŻ' } },
      },
      dzial2: { osobyReprezentujacePZ: [os('A'), { ...os('B'), funkcjaWOddziale: 'DYREKTOR ODDZIAŁU' }] },
    } } });
    expect(x.entity).toMatchObject({ name: 'OMEGA TEST ODDZIAŁ W POLSCE', legalForm: 'foreign_branch', shareCapital: null, address: { city: 'WARSZAWA', voivodeship: 'mazowieckie', postalCode: '00-001' } });
    expect(x.relationships.map((r) => [r.role, r.functionTitle])).toEqual([['board_member', 'REPREZENTANT W ODDZIALE'], ['board_member', 'DYREKTOR ODDZIAŁU']]);
  });

  it('spółka komandytowa: komplementariusz, komandytariusz i suma komandytowa', () => {
    const x = partnership('SPÓŁKA KOMANDYTOWA', { wspolnicyPartnerzy: [
      { nazwa: 'GAMA TEST SP. Z O.O.', krs: { krs: '0099990002' }, czyJestKomandytariuszem: false },
      { ...os('A'), czyJestKomandytariuszem: true, wysokoscSumyKomandytowej: '333333,34 PLN' },
      { ...os('B'), czyJestKomandytariuszem: true, wysokoscSumyKomandytowej: '1.000 ZŁ, WSPÓLNIE Z KIMŚ' },
      { ...os('C'), czyJestKomandytariuszem: true, wysokoscSumyKomandytowej: '1.000.000 ZŁ. (JEDEN MILION ZŁOTYCH)' },
    ] });
    expect(x.entity.name).toBe('GAMA TEST SPÓŁKA');
    expect(x.relationships.map((r) => [r.role, r.functionTitle])).toEqual([['general_partner', null], ['limited_partner', 'SUMA KOMANDYTOWA 333 333,34 PLN'], ['limited_partner', null], ['limited_partner', 'SUMA KOMANDYTOWA 1 000 000,00 PLN']]);
  });

  it('spółka jawna i komandytowo-akcyjna: wspólnicy z tej samej listy', () => {
    expect(partnership('SPÓŁKA JAWNA', { wspolnicyPartnerzy: [os('A'), os('B')] }).relationships.map((r) => r.role)).toEqual(['shareholder', 'shareholder']);
    expect(partnership('SPÓŁKA KOMANDYTOWO-AKCYJNA', { wspolnicyPartnerzy: [os('A')] }).relationships.map((r) => r.role)).toEqual(['general_partner']);
  });

  it('prosta spółka akcyjna: kapitał akcyjny', () => {
    expect(partnership('PROSTA SPÓŁKA AKCYJNA', { kapitalPSA: { wysokoscKapitaluAkcyjnego: { wartosc: '1000,00', waluta: 'PLN' } } }).entity.shareCapital).toBe(1000);
  });

  const real = (krs: string) => mapOdpis(JSON.parse(fx(`real/krs-${krs}-aktualny.json`)));

  it('spółka akcyjna z jedynym akcjonariuszem (Skarb Państwa) i RN', () => {
    const x = real('0000019193');
    expect(x.entity).toMatchObject({ krs: '0000019193', nip: '5250000251', regon: '000126801', legalForm: 'sa', registeredAt: '2001-06-11', shareCapital: 10150715600, shareCapitalPaid: 10150715600 });
    expect(x.entity.address).toMatchObject({ voivodeship: 'mazowieckie', terytVoiv: '14', postalCode: '02-305' });
    expect(x.entity.pkd?.find((p) => p.isPrimary)?.code).toBe('70.10.Z');
    const sh = x.relationships.filter((r) => r.role === 'shareholder');
    expect(sh).toHaveLength(1);
    expect(sh[0]).toMatchObject({ holder: { entity: { name: 'SKARB PAŃSTWA', krs: null } }, ownershipPct: null });
    expect(x.relationships.some((r) => r.role === 'supervisory_board')).toBe(true);
    expect(x.lastEntry).toMatchObject({ no: 216, date: '2026-10-08' });
  });

  it('sp. z o.o. z jednym wspólnikiem zagranicznym: 100% i kwoty z kropkami tysięcy', () => {
    const x = real('0000635012');
    expect(x.entity).toMatchObject({ legalForm: 'sp_zoo', regon: '365331553', shareCapital: 40_000_000 });
    const sh = x.relationships.filter((r) => r.role === 'shareholder');
    expect(sh).toEqual([expect.objectContaining({ holder: { entity: { name: 'ALLEGRO.EU SA', krs: null, regon: null } }, sharesCount: 800_000, sharesValue: 40_000_000, ownershipPct: 100, isSoleShareholder: true })]);
  });

  it('dwóch wspólników: udziały procentowe z wartości udziałów', () => {
    const x = real('0000240611');
    const pct = x.relationships.filter((r) => r.role === 'shareholder').map((r) => r.ownershipPct);
    expect(pct).toEqual([90, 10]);
  });

  it('osoby fizyczne są zanonimizowane przez API – oznaczamy je i ostrzegamy', () => {
    const x = real('0000635012');
    const people = x.relationships.filter((r) => 'person' in r.holder);
    expect(people.length).toBeGreaterThan(0);
    expect(people.every((r) => 'person' in r.holder && r.holder.person.anonymized)).toBe(true);
    expect(x.warnings.join(' ')).toMatch(/zanonimizowane/);
  });
});

describe('Biała Lista – prawdziwa odpowiedź API (nagrana 10.12.2026)', () => {
  it('mapuje status, requestId i rachunki', () => {
    const body = new TextEncoder().encode(fx('real/vat-5260250995-2026-12-10.json'));
    const m = vatWhitelistConnector.map({ source: 'vat_whitelist', kind: 'vat_search', externalId: '5260250995:2026-12-10', contentType: 'application/json', body, sha256: sha256(body), fetchedAt: new Date(), fromCache: false });
    expect(m).toMatchObject({ status: 'active', krs: '0000010681', regon: '012100784', registrationDate: '1996-01-01', hasVirtualAccounts: true, mfRequestId: 'hoKX2-99g244i' });
    expect(m.accounts.length).toBe(156);
  });
});

describe('konektor Białej Listy – mapowanie', () => {
  it('mapuje status czynny i rachunki', () => {
    const body = new TextEncoder().encode(fx('vat-search-syntetyczny.json'));
    const m = vatWhitelistConnector.map({ source: 'vat_whitelist', kind: 'vat_search', externalId: '9999000010:2026-12-10', contentType: 'application/json', body, sha256: sha256(body), fetchedAt: new Date(), fromCache: false });
    expect(m).toMatchObject({ nip: '9999000010', status: 'active', asOfDate: '2026-12-10', mfRequestId: 'Ab12c-3de45f6', accounts: ['61109010140000071219812874'] });
  });
});

describe('konektor Białej Listy – paczka NIP (search/nips)', () => {
  it('mapuje wpisy po identyfikatorze; pusty wpis = brak na liście, NIP bez wpisu pominięty', () => {
    const one = JSON.parse(fx('vat-search-syntetyczny.json'));
    const body = new TextEncoder().encode(JSON.stringify({ result: { requestId: 'R-1', entries: [
      { identifier: '9999000010', subjects: [one.result.subject] },
      { identifier: '5260250995', subjects: [] },
    ] } }));
    const m = vatWhitelistBatchConnector.map({ source: 'vat_whitelist', kind: 'vat_search', externalId: '9999000010,5260250995,7010889591:2026-12-25', contentType: 'application/json', body, sha256: sha256(body), fetchedAt: new Date(), fromCache: false });
    expect(m.map((x) => [x.nip, x.status])).toEqual([['9999000010', 'active'], ['5260250995', 'not_registered']]);
    expect(m[0]).toMatchObject({ asOfDate: '2026-12-25', mfRequestId: 'R-1', accounts: ['61109010140000071219812874'] });
  });
});

describe('identyfikatory i formaty', () => {
  it('waliduje NIP i REGON', () => {
    expect(isValidNip('5260250995')).toBe(true);
    expect(isValidNip('5260250996')).toBe(false);
    expect(isValidRegon('999900017')).toBe(true);
  });
  it('parsuje kwoty i udziały', () => {
    expect(parsePlAmount('1.234.567,89')).toBe(1234567.89);
    expect(parsePlAmount('5 000,00 zł')).toBe(5000);
    expect(parseSharesText('1 000 AKCJI O ŁĄCZNEJ WARTOŚCI 100.000,00 ZŁ')).toEqual({ count: 1000, value: 100000 });
    const cases: [string, number, number, number][] = [ // opis, kapitał, liczba, wartość
      ['50 UDZIAŁÓW O ŁĄCZNEJ WARTOŚCI 2.500 PLN', 5000, 50, 2500],
      ['100 UDZIAŁÓW O ŁĄCZNEJ WARTOŚCI 5,000.00 ZŁ (SŁOWNIE: PIĘĆ TYSIĘCY ZŁOTYCH)', 5000, 100, 5000],
      ['80 UDZIAŁÓW O ŁĄCZNEJ WARTOŚCI 4,000 ZŁ', 5000, 80, 4000],
      ['244 000 UDZIAŁÓW O ŁĄCZNEJ WARTOŚCI 12 200.000 ZŁ', 12200000, 244000, 12200000],
      ['180 UDZIAŁÓW O WARTOŚCI 50 ZŁ KAŻDY O ŁĄCZNEJ WRTOŚCI NOMINALNEJ 9000,00 ZŁ', 10000, 180, 9000],
      ['50 UDZIAŁÓW O WARTOŚCI 50 ZŁ (PIĘĆDZIESIĄT ZŁOTYCH KAŻDY), O ŁĄCZNEJ WARTOŚCI 2 500,00 ZŁ', 5000, 50, 2500],
      ['10 UDZIAŁÓW PO 1340 ZŁ KAŻDY, ŁĄCZNIE 13.400 ZŁ', 134000, 10, 13400],
      ['10 UDZIAŁÓW PO 500 ZŁ', 10000, 10, 5000],
      ['11 (JEDENAŚCIE) UDZIAŁÓW O ŁĄCZNEJ WYSOKOŚCI 1100,00 (JEDEN TYSIĄC STO) ZŁOTYCH', 10000, 11, 1100],
      ['120 UDZIAŁÓW, ŁĄCZNA WYSOKOŚĆ: 120.000 /STO DWADZIEŚCIA TYSIĘCY/ ZŁ', 300000, 120, 120000],
      ['200 UDZIAŁÓW O ŁĄCZNEJ WYSOKOŚCI 10.000', 50000, 200, 10000],
      ['20 UDZIAŁÓW; 20000 PLN', 100000, 20, 20000],
      ['40 UDZIAŁÓW O ŁĄCZNEJ WARTOŚCI 50 ZŁ', 5000, 40, 2000], // wpisana wartość jednego udziału
      ['1000 UDZIAŁÓW O ŁĄCZNEJ WARTOŚCI 5000 ZŁ', 5000, 1000, 5000], // stary nominał poniżej 50 zł
    ];
    for (const [text, capital, count, value] of cases) expect(parseSharesText(text, capital), text).toEqual({ count, value });
    expect(parseSharesText('1.987 UDZIAŁÓW O WARTOŚCI NOMINALNEJ 68,250303766707169 ZŁOTYCH KAŻDY UDZIAŁ O ŁĄCZNEJ WARTOŚCI NOMINALNEJ 135.613,353584447144803 ZŁOTYCH')).toEqual({ count: 1987, value: 135613.35 });
    expect(parseSharesText('BRAK DANYCH')).toEqual({ count: null, value: null });
  });
});

// ---------- polityki: cache, retry, limit, breaker, tryby ----------
function fakeConnector(behaviour: () => Promise<void>, opts: Partial<Connector<{ id: string }, string>> = {}) {
  let calls = 0;
  const c: Connector<{ id: string }, string> = {
    id: 'krs',
    rateLimit: { rps: 2, maxConcurrency: 1 },
    cache: { ttlSeconds: 60, serveStaleOnError: true },
    retry: { attempts: 3, baseDelayMs: 10, retryOn: (s) => s === 'network' || (typeof s === 'number' && s >= 500), breaker: { failureThreshold: 2, cooldownMs: 1000 } },
    cacheKey: (q) => q.id,
    async fetch(q) {
      calls++;
      await behaviour();
      const body = new TextEncoder().encode(`body-${q.id}`);
      return [{ source: 'krs', kind: 'test', externalId: q.id, contentType: 'application/json', body, sha256: sha256(body), fetchedAt: new Date(0), fromCache: false } as RawFetch];
    },
    map: (r) => Buffer.from(r.body).toString(),
    ...opts,
  };
  return { c, calls: () => calls };
}

function clock() {
  let t = 1_700_000_000_000;
  return { now: () => t, sleep: async (ms: number) => { t += ms; } };
}

const ctx = (mode: 'live' | 'mock' | 'record' | 'replay' = 'live') => ({ mode, runId: 1 });

describe('withPolicies', () => {
  it('cache: drugie wywołanie nie idzie do źródła', async () => {
    const k = clock();
    const f = fakeConnector(async () => {});
    const w = withPolicies(f.c, { store: new MemoryStore(k.now), fixturesDir: '/nonexistent', ...k });
    expect((await w.fetchAndMap({ id: 'a' }, ctx())).mapped).toEqual(['body-a']);
    const second = await w.fetchRaw({ id: 'a' }, ctx());
    expect(second[0]!.fromCache).toBe(true);
    expect(f.calls()).toBe(1);
  });

  it('retry: ponawia błąd 5xx, nie ponawia 404', async () => {
    const k = clock();
    let n = 0;
    const f = fakeConnector(async () => { if (n++ < 2) throw new HttpError(503, 'down'); });
    const w = withPolicies(f.c, { store: new MemoryStore(k.now), fixturesDir: '/x', ...k });
    await expect(w.fetchRaw({ id: 'b' }, ctx())).resolves.toHaveLength(1);
    expect(f.calls()).toBe(3);

    const g = fakeConnector(async () => { throw new HttpError(404, 'nie ma'); });
    const w2 = withPolicies(g.c, { store: new MemoryStore(k.now), fixturesDir: '/x', ...k });
    await expect(w2.fetchRaw({ id: 'c' }, ctx())).rejects.toThrow('nie ma');
    expect(g.calls()).toBe(1);
  });

  it('rate limit: najwyżej rps żądań na sekundę', async () => {
    const k = clock();
    const times: number[] = [];
    const f = fakeConnector(async () => { times.push(k.now()); }, { cache: { ttlSeconds: 0, serveStaleOnError: false } });
    const w = withPolicies(f.c, { store: new MemoryStore(k.now), fixturesDir: '/x', ...k });
    for (const id of ['1', '2', '3', '4', '5']) await w.fetchRaw({ id }, ctx());
    const perSecond = new Map<number, number>();
    for (const t of times) perSecond.set(Math.floor(t / 1000), (perSecond.get(Math.floor(t / 1000)) ?? 0) + 1);
    expect(Math.max(...perSecond.values())).toBeLessThanOrEqual(2);
  });

  it('dzienny limit zapytań', async () => {
    const k = clock();
    const f = fakeConnector(async () => {}, { rateLimit: { rps: 100, maxConcurrency: 1, dailyQuota: 2 }, cache: { ttlSeconds: 0, serveStaleOnError: false } });
    const w = withPolicies(f.c, { store: new MemoryStore(k.now), fixturesDir: '/x', ...k });
    await w.fetchRaw({ id: '1' }, ctx());
    await w.fetchRaw({ id: '2' }, ctx());
    await expect(w.fetchRaw({ id: '3' }, ctx())).rejects.toBeInstanceOf(QuotaExceededError);
  });

  it('circuit breaker otwiera się po serii błędów, a stale cache ratuje odpowiedź', async () => {
    const k = clock();
    let fail = false;
    const f = fakeConnector(async () => { if (fail) throw new HttpError(500, 'x'); }, { cache: { ttlSeconds: 1, serveStaleOnError: true } });
    const store = new MemoryStore(k.now);
    const w = withPolicies(f.c, { store, fixturesDir: '/x', ...k });
    await w.fetchRaw({ id: 's' }, ctx());          // zapis do stale cache
    fail = true;
    await k.sleep(5000);                            // cache wygasł
    const stale = await w.fetchRaw({ id: 's' }, ctx());
    expect(stale[0]!.fromCache).toBe(true);
    await expect(w.fetchRaw({ id: 'z' }, ctx())).rejects.toBeInstanceOf(HttpError); // 2. seria błędów
    await expect(w.fetchRaw({ id: 'q' }, ctx())).rejects.toBeInstanceOf(CircuitOpenError);
    await k.sleep(1500);
    fail = false;
    await expect(w.fetchRaw({ id: 'q' }, ctx())).resolves.toHaveLength(1); // po cooldownie działa
  });

  it('record zapisuje fixture, a mock/replay go odtwarza', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'fx-'));
    const k = clock();
    const f = fakeConnector(async () => {});
    const w = withPolicies(f.c, { store: new MemoryStore(k.now), fixturesDir: dir, ...k });
    await w.fetchRaw({ id: 'rec/1' }, ctx('record'));
    expect(JSON.parse(await readFile(join(dir, 'krs', 'rec_1.json'), 'utf8'))).toHaveLength(1);
    const replayed = await w.fetchAndMap({ id: 'rec/1' }, ctx('mock'));
    expect(replayed.mapped).toEqual(['body-rec/1']);
    await expect(w.fetchRaw({ id: 'brak' }, ctx('replay'))).rejects.toBeInstanceOf(FixtureMissingError);
  });
});
