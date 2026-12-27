import { describe, expect, it } from 'vitest';
import { summarizeHistory, sharesOnly } from '../src/history/summary.js';

const v = (o: object, from: number, to?: number) => ({ ...o, nrWpisuWprow: String(from), ...(to ? { nrWpisuWykr: String(to) } : {}) });
const odpis = {
  odpis: {
    naglowekP: {
      numerKRS: '0000000123', stanZDnia: '10.12.2026',
      wpis: [1, 2, 3, 4].map((n) => ({ numerWpisu: n, dataWpisu: `0${n}.03.20${10 + n}` })),
    },
    dane: {
      dzial1: {
        danePodmiotu: { nazwa: [v({ nazwa: 'STARA  SPÓŁKA' }, 1, 3), v({ nazwa: 'NOWA SPÓŁKA' }, 3)] },
        siedzibaIAdres: { adres: [v({ ulica: 'UL. LEŚNA', nrDomu: '1', nrLokalu: '2', kodPocztowy: '00-001', miejscowosc: 'WARSZAWA' }, 1)] },
        kapital: { wysokoscKapitaluZakladowego: [v({ wartosc: '5000,00', waluta: 'PLN' }, 1, 2), v({ wartosc: '1 000 000,50', waluta: 'PLN' }, 2)] },
        wspolnicySpzoo: [
          { nazwa: [v({ nazwa: 'BYŁA MATKA S.A.' }, 1, 4)], krs: [v({ krs: '0000000777' }, 1, 4)], posiadaneUdzialy: [v({ posiadaneUdzialy: '100 UDZIAŁÓW' }, 1, 4)] },
          { nazwa: [v({ nazwa: 'WRÓCIŁA SP. Z O.O.' }, 1, 2)], krs: [v({ krs: '0000000888' }, 1, 2)] },
          { nazwa: [v({ nazwa: 'WRÓCIŁA SP. Z O.O.' }, 3)], krs: [v({ krs: '0000000888' }, 3)] },
          { nazwisko: [v({ nazwisko: { nazwiskoICzlon: 'K*******' } }, 1, 4)], identyfikator: [v({ pesel: '8**********' }, 1, 4)] },
        ],
      },
      dzial3: { wzmiankiOZlozonychDokumentach: { wzmiankaOZlozeniuRocznegoSprawozdaniaFinansowego: [{ pozycja: [
        v({ zaOkresOdDo: 'OD 01.01.2024 DO 31.12.2024' }, 4), v({ zaOkresOdDo: '01.01.2011 - 31.12.2011' }, 2)] }] } },
    },
  },
};

describe('skrót historii z odpisu pełnego', () => {
  const h = summarizeHistory(odpis)!;
  it('zbiera dawne nazwy, kapitał i ostatnie sprawozdanie', () => {
    expect(h).toMatchObject({ krs: '0000000123', entry_no: 4, entries: 4, as_of: '2026-12-10', fs_period: '2024-12-31', fs_entry: '2014-03-04' });
    expect(h.names).toEqual([['STARA SPÓŁKA', '2011-03-01', '2013-03-03']]);
    expect(h.data.capital).toEqual([['5000', '2011-03-01', '2012-03-02'], ['1000000.5', '2012-03-02', null]]);
    expect(h.data.addresses).toBeUndefined(); // jeden adres przez cały czas
  });
  it('byli wspólnicy: tylko spółki, bez tych, które nadal są wspólnikami, i bez osób', () => {
    expect(h.holders).toEqual([['0000000777', 'BYŁA MATKA S.A.', '100 UDZIAŁÓW', '2011-03-01', '2014-03-04']]);
    expect(JSON.stringify(h)).not.toMatch(/K\*|8\*|pesel/i);
  });
  it('odrzuca odpowiedź, która nie jest odpisem', () => expect(summarizeHistory({ status: 404 })).toBeNull());
});

it('udziały byłego wspólnika bez nazwisk współwłaścicieli', () => {
  expect(sharesOnly('10 UDZIAŁÓW O WARTOŚCI 5 000 ZŁ WE WSPÓŁWŁASNOŚCI Z JANEM TESTOWYM')).toBe('10 UDZIAŁÓW O WARTOŚCI 5 000 ZŁ');
  expect(sharesOnly('100 UDZIAŁÓW')).toBe('100 UDZIAŁÓW');
});
