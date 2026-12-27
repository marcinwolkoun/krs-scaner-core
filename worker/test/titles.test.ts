import { describe, expect, it } from 'vitest';
import { proxyKind, safeFunction } from '../src/connectors/krs/titles.js';

// dane zmyślone; numer ma tylko kształt numeru PESEL
describe('opisy funkcji i prokury bez danych osób', () => {
  it('rodzaj prokury ze stałej listy, bez opisu', () => {
    expect(proxyKind('PROKURA ŁĄCZNA Z PANEM IKSIŃSKIM (PESEL 00000000000)')).toBe('PROKURA ŁĄCZNA');
    expect(proxyKind('ŁĄCZNA Z CZŁONKIEM ZARZĄDU')).toBe('PROKURA ŁĄCZNA Z CZŁONKIEM ZARZĄDU');
    expect(proxyKind('ODDZIELNA (SAMOISTNA)')).toBe('PROKURA SAMOISTNA');
    expect(proxyKind('IKSIŃSKI 00000000000')).toBe('PROKURA');
    expect(proxyKind(null)).toBeNull();
  });
  it('nazwa funkcji: zwykła zostaje, z numerem znika', () => {
    expect(safeFunction('WICEPREZES ZARZĄDU')).toBe('WICEPREZES ZARZĄDU');
    expect(safeFunction('CZŁONEK ZARZĄDU 00000000000')).toBeNull();
  });
});
