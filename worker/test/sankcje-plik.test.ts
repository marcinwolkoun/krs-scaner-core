import { describe, expect, it } from 'vitest';
import { parseSanctionsFile } from '../src/sankcje/file.js';

describe('plik z listą sankcyjną', () => {
  const now = new Date('2026-12-28T12:00:00Z');
  const file = (o: object = {}, row: object = {}) => JSON.stringify({ fetchedAt: '2026-12-28T09:25:00.000Z', updatedOn: '2026-11-03', entries: 132, removed: 12,
    rows: Array.from({ length: 61 }, (_, i) => ({ krs: String(i).padStart(10, '0'), nip: null, listedOn: '2022-04-26', ...(i ? {} : row) })), ...o });
  it('przyjmuje pełny plik, także wpis z samym NIP', () => {
    expect(parseSanctionsFile(file({}, { krs: null, nip: '5272848379' }), now)).toMatchObject({ fetchedAt: new Date('2026-12-28T09:25:00Z'), updatedOn: '2026-11-03', entries: 132 });
  });
  it('odrzuca niepełny plik, złe daty i nieprawidłowe wiersze', () => {
    expect(() => parseSanctionsFile(file({ rows: [] }), now)).toThrow('niepełną');
    expect(() => parseSanctionsFile(file({ fetchedAt: '2027-05-01T00:00:00Z' }), now)).toThrow('data');
    expect(() => parseSanctionsFile(file({ updatedOn: null }), now)).toThrow('zmiany');
    for (const row of [{ krs: '731875' }, { krs: null }, { nip: '5272848379' }, { listedOn: '26.04.2022' }]) expect(() => parseSanctionsFile(file({}, row), now)).toThrow('wiersz');
  });
});
