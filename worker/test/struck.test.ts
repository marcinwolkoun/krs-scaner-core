import { describe, expect, it } from 'vitest';
import { struckOffDate } from '../src/connectors/krs/struck.js';

const odpis = (...wpis: [number, string, string][]) => ({ odpis: { naglowekP: { wpis: wpis.map(([numerWpisu, opis, dataWpisu]) => ({ numerWpisu, opis, dataWpisu })) } } });

describe('wykreślenie z KRS', () => {
  it('data z ostatniego wpisu', () => {
    expect(struckOffDate(odpis([2, 'WYKREŚLENIE Z KRAJOWEGO REJESTRU SĄDOWEGO', '11.03.2019'], [1, 'REJESTRACJA', '01.02.2016']))).toBe('2019-03-11');
  });
  it('zwykły wpis albo wpis po uchylonym wykreśleniu to nie wykreślenie', () => {
    expect(struckOffDate(odpis([1, 'ZMIANA DANYCH', '11.03.2019']))).toBeNull();
    expect(struckOffDate(odpis([1, 'WYKREŚLENIE Z KRAJOWEGO REJESTRU SĄDOWEGO', '11.03.2019'], [2, 'ZMIANA DANYCH', '12.05.2019']))).toBeNull();
    expect(struckOffDate({})).toBeNull();
  });
});
