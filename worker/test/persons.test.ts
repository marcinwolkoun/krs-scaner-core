import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { matchesMask, peselMatchesMask, personMatchesMask } from '../src/persons/mask.js';
import { extractSigners } from '../src/persons/signers.js';

describe('maski API KRS', () => {
  it('dopasowuje pierwszą literę i długość', () => {
    expect(matchesMask('K*******', 'Kowalski')).toBe(true);
    expect(matchesMask('K*******', 'Kowalska')).toBe(true);
    expect(matchesMask('K*******', 'Kowal')).toBe(false);
    expect(matchesMask('N*******', 'Kowalski')).toBe(false);
    expect(matchesMask('Ś******-N****', 'Świątek-Nowak')).toBe(true);
    expect(matchesMask('Ś******', 'Świątek-Nowak')).toBe(false);
  });
  it('sprawdza pierwszą cyfrę PESEL, gdy jest', () => {
    expect(peselMatchesMask('8**********', '85020312345')).toBe(true);
    expect(peselMatchesMask('7**********', '85020312345')).toBe(false);
    expect(peselMatchesMask(null, '85020312345')).toBe(true);
  });
  it('drugie imię sprawdza tylko, gdy obie strony je mają', () => {
    const m = { firstName: 'Ł*****', secondNames: 'P****', lastName: 'Ś******-N****', peselMasked: '8**********' };
    expect(personMatchesMask(m, { firstName: 'Łukasz', lastName: 'Świątek-Nowak' })).toBe(true);
    expect(personMatchesMask(m, { firstName: 'Łukasz', secondNames: 'Jan', lastName: 'Świątek-Nowak' })).toBe(false);
  });
});

describe('podpisy e-sprawozdania', () => {
  const xml = readFileSync(new URL('./fixtures/signatures/podpisy-syntetyczne.xml', import.meta.url), 'utf8');
  it('czyta podpis kwalifikowany (GN/SN/PNOPL) i pomija certyfikat CA', () => {
    const s = extractSigners(xml);
    expect(s).toHaveLength(2);
    expect(s[0]).toMatchObject({ firstName: 'Łukasz', secondNames: 'Piotr', lastName: 'Świątek-Nowak', pesel: '85020312345', method: 'certificate', signedAt: '2025-06-20T10:15:00Z' });
  });
  it('czyta profil zaufany zakodowany base64', () => {
    expect(extractSigners(xml)[1]).toMatchObject({ firstName: 'Anna', lastName: 'Kowalczyk', pesel: '90070712345', method: 'trusted_profile' });
  });
  it('plik bez podpisów daje pustą listę', () => {
    expect(extractSigners('<a><b>1</b></a>')).toEqual([]);
  });
});

describe('odpis KRS w PDF (tekst z pdftotext)', async () => {
  const { parseKrsPdfText } = await import('../src/persons/krs-pdf.js');
  const fx = (n: string) => readFileSync(new URL(`./fixtures/krs-pdf/${n}`, import.meta.url), 'utf8');

  it('odpis aktualny: zarząd, prokurenci, PESEL, pomija wspólnika-spółkę', () => {
    const r = parseKrsPdfText(fx('odpis-aktualny-0000635012-dane-zmienione.txt'));
    expect(r).toMatchObject({ krs: '0000635012', kind: 'aktualny', asOf: '2026-12-10' });
    expect(r.persons).toHaveLength(9);
    expect(r.persons[0]).toMatchObject({ role: 'board_president', functionTitle: 'PREZES ZARZĄDU', firstName: 'Anna', lastName: 'Zielińska', current: true });
    expect(r.persons[0]!.pesel).toMatch(/^\d{11}$/);
    expect(r.persons.filter((p) => p.role === 'proxy')).toHaveLength(7);
    expect(r.persons.find((p) => p.lastName === 'Wróbel')!.pesel).toBeNull(); // cudzoziemiec bez PESEL
    expect(r.persons.some((p) => p.role === 'shareholder')).toBe(false);
  });

  it('odpis pełny: historia wpisów i stan aktualny', () => {
    const r = parseKrsPdfText(fx('odpis-pelny-0000240611-dane-zmienione.txt'));
    expect(r.kind).toBe('pelny');
    expect(r.persons).toHaveLength(13);
    const board = r.persons.filter((p) => p.role === 'board_member');
    expect(board.filter((p) => p.current)).toHaveLength(2);
    expect(board[0]).toMatchObject({ entryFrom: 1, entryTo: 2, current: false });
    const proxies = r.persons.filter((p) => p.role === 'proxy');
    expect(proxies.map((p) => p.current)).toEqual([false, true]);
  });
});

describe('Monitor Sądowy i Gospodarczy: wpisy KRS', async () => {
  const { parseMsigIssue } = await import('../src/persons/msig.js');
  const raw = readFileSync(new URL('./fixtures/msig/numer-syntetyczny-raw.txt', import.meta.url), 'utf8');
  const r = parseMsigIssue(raw);

  it('czyta tylko właściwy dział XV, do "Cena brutto"', () => {
    expect(r.entries).toBe(3);
    expect(r.events.every((e) => ['0099900001', '0099900002'].includes(e.krs))).toBe(true);
  });
  it('wpis pierwszy: wspólnicy-osoby i zarząd, pomija wspólnika-spółkę i PRub. wkładów', () => {
    const p5 = r.events.filter((e) => e.position === 5);
    expect(p5.map((e) => `${e.op}:${e.role}:${e.lastName}`)).toEqual([
      // domyślnie łączymy bez dywizu (zwykle to przeniesienie sylaby); wariant z dywizem w lastNameAlt
      'add:shareholder:Zielińskanowak', 'add:board_president:Zielińskanowak', 'add:board_member:Kowalski',
    ]);
    expect(p5[0]).toMatchObject({ firstName: 'Anna', secondNames: 'Magdalena', pesel: '85020312345', entryNo: 1, entryDate: '2024-12-17' });
    expect(p5[2]!.functionTitle).toBe('WICEPREZES ZARZĄDU');
  });
  it('przeniesienie nazwiska na dywizie daje dwa warianty', () => {
    const e = r.events[0]!;
    expect([e.lastName, e.lastNameAlt].sort()).toEqual(['Zielińska-Nowak', 'Zielińskanowak'].sort());
  });
  it('wpis kolejny: wykreślenie i wpis w zarządzie, prokurent bez PESEL', () => {
    const p6 = r.events.filter((e) => e.position === 6);
    expect(p6.map((e) => `${e.op}:${e.role}:${e.lastName}`)).toEqual([
      'remove:board_president:Płatek', 'add:board_president:Wróbel', 'add:proxy:Smith',
    ]);
    expect(p6[2]).toMatchObject({ firstName: 'John', secondNames: 'Paul', pesel: null, functionTitle: 'PROKURA SAMOISTNA' });
  });
});
