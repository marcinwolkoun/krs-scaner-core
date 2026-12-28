import { describe, expect, it } from 'vitest';
import { currentProceeding, lastDateIn } from '../src/connectors/krs/status.js';

const proceedingStatus = (d6: unknown) => currentProceeding(d6)?.status ?? null;

const R = 'postepowanieRestrukturyzacyjneNaprawczePrzymusowaRestrukturyzacjaUporzadkowanaLikwidacja';
const RO = 'otwarciePostepowaniaRestrukturyzacyjnegoNaprawczegoPrzymusowejRestrukturyzacjiUporzadkowanejLikwidacji';
const RZ = 'zakonczeniePostepowaniaRestrukturyzacyjnegoNaprawczegoPrzymusowejRestrukturyzacjiUporzadkowanejLikwidacji';
const bank = (start: string | null, end: string | null) => ({
  informacjaOOgloszeniuUpadlosci: start ? { organWydajacy: 'SĄD', data: start } : {},
  opisZakonczeniaProcesuUpadlosci: end ? { opisSposobuZakonczeniaPostepowania: 'UMORZENIE', dataZakonczeniaPostepowania: end } : {},
  informacjaOUchyleniuUkladu: {},
});

describe('stan z działu 6 odpisu', () => {
  it('upadłość trwa tylko bez zakończenia', () => {
    expect(proceedingStatus({ postepowanieUpadlosciowe: [bank('19.08.2025', null)] })).toBe('in_bankruptcy');
    expect(proceedingStatus({ postepowanieUpadlosciowe: [bank('24.03.2005', '22.12.2006')] })).toBeNull();
    expect(proceedingStatus({ postepowanieUpadlosciowe: [bank(null, null)] })).toBeNull();
    // zakończenie w osobnym wpisie
    expect(proceedingStatus({ postepowanieUpadlosciowe: [bank('11.02.2020', null), bank(null, '22.10.2021')] })).toBeNull();
    // druga, nowsza upadłość po zakończonej
    expect(proceedingStatus({ postepowanieUpadlosciowe: [bank('01.02.2010', '01.02.2012'), bank('11.02.2024', null)] })).toBe('in_bankruptcy');
    expect(proceedingStatus({ postepowanieUpadlosciowe: [bank(null, '01.02.2012'), bank('11.02.2024', null)] })).toBe('in_bankruptcy');
  });

  it('uchylona likwidacja nie jest likwidacją, a upadłość ma pierwszeństwo', () => {
    expect(proceedingStatus({ likwidacja: [{ otwarcieLikwidacji: 'UCHWAŁA' }] })).toBe('in_liquidation');
    expect(proceedingStatus({ likwidacja: [{ otwarcieLikwidacji: 'UCHWAŁA', zakonczenieLikwidacji: 'DALSZE ISTNIENIE' }] })).toBeNull();
    expect(proceedingStatus({ likwidacja: [{ otwarcieLikwidacji: 'UCHWAŁA' }], postepowanieUpadlosciowe: [bank('19.08.2025', null)] })).toBe('in_bankruptcy');
  });

  it('zawieszenie działalności trwa bez daty wznowienia i ustępuje postępowaniom', () => {
    const z = [{ dataZawieszenia: '06.05.2022', dataWznowienia: '07.05.2024' }, { dataZawieszenia: '31.03.2025' }];
    expect(currentProceeding({ zawieszenieWznowienie: z })).toEqual({ status: 'suspended', since: '2025-03-31' });
    expect(currentProceeding({ zawieszenieWznowienie: z.slice(0, 1) })).toBeNull();
    expect(proceedingStatus({ zawieszenieWznowienie: z, likwidacja: [{ otwarcieLikwidacji: 'UCHWAŁA' }] })).toBe('in_liquidation');
    // odpis pełny: każde pole to lista wersji
    expect(currentProceeding({ zawieszenieWznowienie: [{ dataZawieszenia: [{ dataZawieszenia: '31.03.2025', nrWpisuWprow: '4' }], dataWznowienia: [] }] })).toEqual({ status: 'suspended', since: '2025-03-31' });
  });

  it('restrukturyzacja z długiego klucza API', () => {
    const open = { organWydajacy: 'SĄD', dataNadaniaKlauzuliWykonalnosci: '24.02.2026', rodzajPostepowania: 'POSTĘPOWANIE RESTRUKTURYZACYJNE' };
    expect(proceedingStatus({ [R]: [{ [RO]: open, [RZ]: {}, uchylenieUkladu: {} }] })).toBe('in_restructuring');
    expect(proceedingStatus({ [R]: [{ [RO]: open, [RZ]: { data: '08.08.2026', opis: 'ZATWIERDZENIE UKŁADU' } }] })).toBeNull();
  });

  it('restrukturyzacja sprzed upadłości i dawne postępowania układowe się nie liczą', () => {
    const open = (d: string) => ({ organWydajacy: 'SĄD', dataNadaniaKlauzuliWykonalnosci: d });
    expect(proceedingStatus({ [R]: [{ [RO]: open('11.12.2019') }], postepowanieUpadlosciowe: [bank('13.10.2022', '01.02.2025')] })).toBeNull();
    expect(proceedingStatus({ postepowanieUkladowe: [{ otwarciePostepowaniaUkladowego: open('23.05.2003') }] })).toBeNull();
    expect(proceedingStatus({ postepowanieUkladowe: [{ otwarciePostepowaniaUkladowego: open('23.05.2023') }] })).toBe('in_restructuring');
  });

  it('odpis pełny: liczą się tylko niewykreślone wersje pól', () => {
    const v = (o: object, wykr?: string) => ({ ...o, nrWpisuWprow: '1', ...(wykr ? { nrWpisuWykr: wykr } : {}) });
    expect(proceedingStatus({ likwidacja: [{ otwarcieLikwidacji: [v({ otwarcieLikwidacji: 'UCHWAŁA' }, '5')], zakonczenieLikwidacji: [] }] })).toBeNull();
    expect(proceedingStatus({ likwidacja: [{ otwarcieLikwidacji: [v({ otwarcieLikwidacji: 'UCHWAŁA' })], zakonczenieLikwidacji: [] }] })).toBe('in_liquidation');
    expect(proceedingStatus({ postepowanieUpadlosciowe: [{ informacjaOOgloszeniuUpadlosci: [v({ data: '13.10.2022' })], opisZakonczeniaProcesuUpadlosci: [v({})] }] })).toBe('in_bankruptcy');
  });

  it('data otwarcia: z pola albo z opisu uchwały', () => {
    expect(currentProceeding({ postepowanieUpadlosciowe: [bank('01.02.2010', '01.02.2012'), bank('11.02.2024', null)] })!.since).toBe('2024-02-11');
    expect(currentProceeding({ likwidacja: [{ otwarcieLikwidacji: 'UCHWAŁA Z DNIA 27 WRZEŚNIA 2023 ROKU, REP. A NR 4178/2023' }] })!.since).toBe('2023-09-27');
    expect(lastDateIn('24.02.2021 R. ZGROMADZENIE WSPÓLNIKÓW, 24.02.2021')).toBe('2021-02-24');
    expect(lastDateIn('REP. A: 1334/2023, 2023-10-27, NOTARIUSZ')).toBe('2023-10-27');
    expect(lastDateIn('3.11,2022;  NOTARIUSZ')).toBe('2022-11-03');
    expect(lastDateIn('NR 13.45.2020, 31.02.2020, REP. 12/2020, 01.01.2099')).toBeNull();
  });

  it('brak działu 6', () => { expect(proceedingStatus(undefined)).toBeNull(); expect(proceedingStatus({})).toBeNull(); });
});
