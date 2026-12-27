import { describe, expect, it } from 'vitest';
import { parseKnfFile } from '../src/knf/file.js';
import { knfOutcome, parseKnfWarnings } from '../src/knf/warnings.js';

const row = (...c: string[]) => `<tr>${c.map((x) => `<td><p>${x}</p></td>`).join('')}</tr>`;
const table = (title: string, ...rows: string[]) => `<h3>${title}</h3><table><tr><th>Lp.</th></tr>${rows.join('')}</table>`;
const UKNF = 'Zawiadomienie z art. 1 ustawy. Zawiadomienie złożone przez UKNF.';
const JOINED = 'Przewodniczący KNF przystąpił do postępowania zainicjowanego przez inny podmiot.';

describe('lista ostrzeżeń KNF', () => {
  it('czyta numery KRS, rodzaj sprawy i orzeczenie', () => {
    const r = parseKnfWarnings(
      table('Zawiadomienia o podejrzeniu popełnienia przestępstwa z art. 171 ustawy Prawo bankowe',
        row('1.', '1. A sp. z&nbsp;o.o.<br>2. B S.A.', '1. KRS 0000000001<br>2. KRS 0000000002', 'P', '-', JOINED),
        row('2.', 'C', 'KRS 000026052', 'P', '-', UKNF),
        row('3.', 'Ktoś podszywający się pod D S.A.', 'KRS 0000000004', 'P', '-', UKNF))
      + table('Zawiadomienia o podejrzeniu popełnienia przestępstwa z art. 89 ustawy o dystrybucji ubezpieczeń (przed 2018 r. ustawy o pośrednictwie ubezpieczeniowym)',
        row('1.', 'E', 'KRS 0000000005 NIP 0123456789012', 'P', 'Sąd wydał wyrok skazujący.', UKNF)),
    );
    expect(r).toEqual({ sections: 2, entries: 4, rows: [
      { krs: '0000000001', kind: 'bank', startedBy: 'other', outcome: null, firms: 2 },
      { krs: '0000000002', kind: 'bank', startedBy: 'other', outcome: null, firms: 2 },
      { krs: '0000000005', kind: 'insurance_sale', startedBy: 'knf', outcome: 'convicted', firms: 1 },
    ] });
  });
  it('nie myli warunkowego umorzenia z umorzeniem ani ze skazaniem', () => {
    expect(knfOutcome('-')).toBeNull();
    expect(knfOutcome('Sąd wydał wyrok warunkowo umarzający postępowanie karne.')).toBe('conditional');
    expect(knfOutcome('Wyrokiem z 2019 r. sąd warunkowo umorzył postępowanie karne.')).toBe('conditional');
    expect(knfOutcome('Prokurator wydał postanowienie o umorzeniu dochodzenia.')).toBe('dismissed');
    expect(knfOutcome('Sąd utrzymał w mocy wyrok skazujący.')).toBe('convicted');
    expect(knfOutcome('Sąd uchylił wyrok skazujący.')).toBe('other');
    expect(knfOutcome('Umorzono dochodzenie. W innej sprawie wydano wyrok skazujący.')).toBe('other');
  });
});

describe('plik z listą KNF', () => {
  const now = new Date('2026-12-28T12:00:00Z');
  const file = (o: object = {}, row: object = {}) => JSON.stringify({ fetchedAt: '2026-12-28T09:15:00.000Z', sections: 13, entries: 664,
    rows: Array.from({ length: 120 }, (_, i) => ({ krs: String(i).padStart(10, '0'), kind: 'bank', startedBy: 'knf', outcome: null, firms: 1, ...(i ? {} : row) })), ...o });
  it('przyjmuje pełny plik z datą pobrania', () => {
    expect(parseKnfFile(file(), now)).toMatchObject({ fetchedAt: new Date('2026-12-28T09:15:00Z'), entries: 664 });
  });
  it('odrzuca niepełny plik, złą datę i nieprawidłowy wiersz', () => {
    expect(() => parseKnfFile(file({ rows: [] }), now)).toThrow('niepełną');
    expect(() => parseKnfFile(file({ fetchedAt: '2027-05-01T00:00:00Z' }), now)).toThrow('data');
    expect(() => parseKnfFile(file({ fetchedAt: undefined }), now)).toThrow('data');
    expect(() => parseKnfFile(file({}, { krs: '123' }), now)).toThrow('wiersz');
    expect(() => parseKnfFile(file({}, { outcome: 'winny' }), now)).toThrow('wiersz');
  });
});
