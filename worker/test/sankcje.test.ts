import { describe, expect, it } from 'vitest';
import { parseSanctions } from '../src/sankcje/lista.js';

const row = (...c: string[]) => `<tr>${c.map((x) => `<td><p>${x}</p></td>`).join('')}</tr>`;
const page = (rows: string) => `
<table><tr><th>Nazwisko i imię</th><th>Dane identyfikacyjne osoby</th><th>U</th><th>Z</th><th>D</th><th>W</th></tr>${row('KOWALSKI Jan', 'KRS 0000999999', 'x', 'a', '26.04.2022', '')}</table>
<table><tr><td>Podmioty Nazwa podmiotu</td><td>Dane</td><td>U</td><td>Z</td><td>D</td><td>W</td></tr>${rows}</table>
<table><tr><th>Tytuł</th><th>Wersja</th><th>Dane zmiany / publikacji</th></tr>${row('Lista', '169.0', '03.11.2026 10:13 X')}${row('Lista', '168.0', '26.05.2026 15:07 Y')}</table>`;

describe('lista sankcyjna MSWiA', () => {
  it('bierze obecne wpisy spółek po pełnym KRS, a bez niego po NIP', () => {
    const r = parseSanctions(page([
      row('A Sp. z o.o.', 'siedziba: Warszawa Nr KRS&nbsp;0000312056 NIP 5222894064', 'KRS 0000111111', 'a', '26.04.2022', '&nbsp;'),
      row('B Sp. z o.o. w likwidacji', 'KRS 731875 REGON 369490797 NIP 5272848379', 'x', 'a', '30.05.2023', ''),
      row('C Sp. z o.o.', 'KRS: 0000284697 NIP: 6312531880', 'x', 'a', '19.04.2024', '31.12.2024'),
    ].join('')));
    expect(r).toEqual({ entries: 3, removed: 1, updatedOn: '2026-11-03', rows: [
      { krs: '0000312056', nip: null, listedOn: '2022-04-26' },
      { krs: null, nip: '5272848379', listedOn: '2023-05-30' },
    ] });
  });
  it('pomija osoby prowadzące działalność, firmy zagraniczne i błędne numery', () => {
    const r = parseSanctions(page([
      row('NOWAK Jan', 'prowadzący działalność NIP 5213545128', 'x', 'a', '30.05.2023', ''),
      row('FGUP Coś', 'Moskwa NIP: 7705122392', 'x', 'a', '13.12.2025', ''),
      row('D Sp. z o.o.', 'NIP 5272848370', 'x', 'a', '30.05.2023', ''),
      row('E Sp. z o.o.', 'KRS 00003120561', 'x', 'a', '30.05.2023', ''),
    ].join('')));
    expect(r.entries).toBe(4);
    expect(r.rows).toEqual([]);
  });
});
