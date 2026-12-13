import { PKD2007, detectPkdVersion, sectionOf } from '../src/loaders/pkd-dictionary.js';
import { msigPkdHits } from '../src/pipeline/msig-pkd.js';
import { describe, expect, it } from 'vitest';
import { envelope, mapLegalPerson, pkdDotted, resultOf, rowsOf, BirClient } from '../src/connectors/regon/bir.js';
import { sectionOf2007 } from '../src/loaders/pkd-dictionary.js';
import { isoDays } from '../src/pipeline/krs-sync.js';

const soap = (op: string, inner: string) =>
  `--uuid:1\r\nContent-Type: application/xop+xml\r\n\r\n<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body><${op}Response xmlns="http://CIS/BIR/PUBL/2014/07"><${op}Result>${inner}</${op}Result></${op}Response></s:Body></s:Envelope>\r\n--uuid:1--`;
const enc = (x: string) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const MAIN = `<root><dane><praw_regon9>999000012</praw_regon9><praw_nip>9990000014</praw_nip><praw_nazwa>KODWERK SP. Z O.O.</praw_nazwa>
<praw_numerWRejestrzeEwidencji>99900001</praw_numerWRejestrzeEwidencji><praw_dataRozpoczeciaDzialalnosci>2015-03-02</praw_dataRozpoczeciaDzialalnosci>
<praw_dataZakonczeniaDzialalnosci></praw_dataZakonczeniaDzialalnosci><praw_adSiedzWojewodztwo_Symbol>06</praw_adSiedzWojewodztwo_Symbol>
<praw_adSiedzPowiat_Symbol>63</praw_adSiedzPowiat_Symbol><praw_adSiedzGmina_Symbol>011</praw_adSiedzGmina_Symbol>
<praw_adSiedzWojewodztwo_Nazwa>LUBELSKIE</praw_adSiedzWojewodztwo_Nazwa><praw_adSiedzMiejscowosc_Nazwa>Lublin</praw_adSiedzMiejscowosc_Nazwa>
<praw_adSiedzKodPocztowy>20001</praw_adSiedzKodPocztowy><praw_adresEmail>BIURO@KODWERK.PL</praw_adresEmail><praw_adresStronyinternetowej>www.kodwerk.pl</praw_adresStronyinternetowej>
<praw_podstawowaFormaPrawna_Nazwa>OSOBA PRAWNA</praw_podstawowaFormaPrawna_Nazwa></dane></root>`;
const PKD = `<root><dane><praw_pkdKod>6201Z</praw_pkdKod><praw_pkdNazwa>DZIAŁALNOŚĆ ZWIĄZANA Z OPROGRAMOWANIEM</praw_pkdNazwa><praw_pkdPrzewazajace>1</praw_pkdPrzewazajace></dane>
<dane><praw_pkdKod>6202Z</praw_pkdKod><praw_pkdNazwa>DORADZTWO</praw_pkdNazwa><praw_pkdPrzewazajace>0</praw_pkdPrzewazajace></dane></root>`;

describe('GUS BIR1.1', () => {
  it('buduje kopertę SOAP 1.2 z WS-Addressing', () => {
    const e = envelope('https://x/UslugaBIRzewnPubl.svc', 'Zaloguj', '<ns:Zaloguj/>');
    expect(e).toContain('<wsa:Action>http://CIS/BIR/PUBL/2014/07/IUslugaBIRzewnPubl/Zaloguj</wsa:Action>');
    expect(e).toContain('<wsa:To>https://x/UslugaBIRzewnPubl.svc</wsa:To>');
  });
  it('wyciąga wynik z odpowiedzi MTOM i dekoduje XML danych', () => {
    expect(resultOf(soap('Zaloguj', 'abc123'), 'Zaloguj')).toBe('abc123');
    const rows = rowsOf(resultOf(soap('DanePobierzPelnyRaport', enc(PKD)), 'DanePobierzPelnyRaport'));
    expect(rows).toHaveLength(2);
  });
  it('kod błędu 4 = brak danych, inne kody = wyjątek', () => {
    expect(rowsOf('<root><dane><ErrorCode>4</ErrorCode><ErrorMessagePl>Nie znaleziono</ErrorMessagePl></dane></root>')).toEqual([]);
    expect(() => rowsOf('<root><dane><ErrorCode>2</ErrorCode><ErrorMessagePl>Za dużo</ErrorMessagePl></dane></root>')).toThrow(/2/);
  });
  it('mapuje osobę prawną z PKD, TERYT i kontaktem', () => {
    const c = mapLegalPerson(rowsOf(MAIN)[0]!, rowsOf(PKD));
    expect(c).toMatchObject({ regon: '999000012', nip: '9990000014', krs: '0099900001', endedAt: null, email: 'biuro@kodwerk.pl', website: 'https://www.kodwerk.pl' });
    expect(c.address).toMatchObject({ postalCode: '20-001', teryt: '0663011', voivodeship: 'LUBELSKIE' });
    expect(c.pkd).toEqual([{ code: '62.01.Z', name: 'DZIAŁALNOŚĆ ZWIĄZANA Z OPROGRAMOWANIEM', primary: true }, { code: '62.02.Z', name: 'DORADZTWO', primary: false }]);
    expect(pkdDotted('4120Z')).toBe('41.20.Z');
  });
  it('klient: logowanie, sid w nagłówku, wyszukiwanie i raporty', async () => {
    const calls: { action: string; sid?: string }[] = [];
    const fake = (async (_url: string, init: RequestInit) => {
      const body = String(init.body);
      const action = body.match(/IUslugaBIRzewnPubl\/(\w+)/)![1]!;
      calls.push({ action, sid: (init.headers as Record<string, string>).sid });
      const res = action === 'Zaloguj' ? 'SID1'
        : action === 'DaneSzukajPodmioty' ? enc('<root><dane><Regon>999000012</Regon><Typ>P</Typ></dane></root>')
        : body.includes('BIR11OsPrawnaPkd') ? enc(PKD) : enc(MAIN);
      return new Response(soap(action, res), { status: 200 });
    }) as unknown as typeof fetch;
    const c = await new BirClient('KLUCZ', 'https://test', fake).legalPerson({ krs: '0099900001' });
    expect(c?.pkd).toHaveLength(2);
    expect(calls.map((x) => x.action)).toEqual(['Zaloguj', 'DaneSzukajPodmioty', 'DanePobierzPelnyRaport', 'DanePobierzPelnyRaport']);
    expect(calls.slice(1).every((x) => x.sid === 'SID1')).toBe(true);
  });
});

describe('PKD i biuletyn', () => {
  it('sekcja PKD 2007 z działu', () => {
    expect(sectionOf2007('62')).toBe('J');
    expect(sectionOf2007('01')).toBe('A');
    expect(sectionOf2007('99')).toBe('U');
    expect(sectionOf2007('04')).toBeNull();
  });
  it('zakres dat biuletynu', () => {
    expect(isoDays('2026-12-30', '2027-01-02')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  });
});

describe('wersja PKD z odpisu', () => {
  it('lista z samymi kodami PKD 2007 zostaje w 2007', () => {
    expect(detectPkdVersion(['62.01.Z', '47.91.Z'])).toBe('2007');
  });
  it('jeden kod spoza PKD 2007 przełącza całą listę na 2025', () => {
    expect(detectPkdVersion(['62.10.B', '72.10.Z', '01.11.Z'])).toBe('2025');
  });
  it('stare kody PKD 2004 spoza obu słowników nie przełączają listy', () => {
    expect(detectPkdVersion(['51.70.A', '74.84.B', '62.01.Z'])).toBe('2007');
  });
  it('sekcje PKD 2025 różnią się od 2007 od działu 61', () => {
    expect(sectionOf('2007', '62')).toBe('J');
    expect(sectionOf('2025', '62')).toBe('K');
    expect(sectionOf('2025', '46')).toBe('G');
  });
  it('słownik PKD 2007 ma pełną strukturę', () => {
    const n = (l: string) => PKD2007.filter((e) => e.level === l).length;
    expect([n('section'), n('division'), n('group'), n('class')]).toEqual([21, 88, 272, 615]);
  });
});

describe('stare kody PKD 2004', () => {
  it('dział 45 z PKD 2004 nie przełącza listy na 2025', () => {
    expect(detectPkdVersion(['45.21.A', '41.20.Z'])).toBe('2007');
  });
});

describe('indeks branżowy z MSiG', () => {
  const raw = [
    'XV. WPISY DO KRAJOWEGO REJESTRU SĄDOWEGO',
    'Poz. 1. BISTRO PRZYKŁAD SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ. KRS 0000123456.',
    'W dniu 14.05.2025 dokonano wpisu do rejestru KRS nr 5 następującej treści:',
    'Dz. 3. Rub. 1. Przedmiot działalności wpisać: 1 1. 56 10 A RESTAURACJE I INNE',
    'STAŁE PLACÓWKI GASTRONOMICZNE 2 2. 47 91 Z SPRZEDAŻ DETALICZNA',
    'Poz. 2. FIRMA BUDOWLANA SPÓŁKA JAWNA. KRS 0000654321.',
    'W dniu 14.05.2025 dokonano wpisu do rejestru KRS nr 7 następującej treści:',
    'Dz. 3. Rub. 1. Przedmiot działalności wpisać: 1 1. 41 20 Z ROBOTY BUDOWLANE',
    'Dz. 3. Rub. 2. Wzmianki o złożonych dokumentach wpisać: 1 1. data złożenia 14.05.2025 56 10 A',
    'Cena brutto: 1 zł',
  ].join('\n');
  it('znajduje spółkę z PKD 56 i pomija kody spoza rubryki przedmiotu działalności', () => {
    expect(msigPkdHits(raw, ['56'])).toEqual([{ krs: '0000123456', codes: ['56.10.A'] }]);
  });
});
