import { describe, expect, it } from 'vitest';
import { proceedingStatus } from '../src/connectors/krs/status.js';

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

  it('brak działu 6', () => { expect(proceedingStatus(undefined)).toBeNull(); expect(proceedingStatus({})).toBeNull(); });
});
