import { describe, expect, it } from 'vitest';
import { lastFilings, periodEnd } from '../src/connectors/krs/filings.js';

describe('sprawozdania z działu 3 odpisu', () => {
  it('odczytuje koniec okresu z różnych zapisów', () => {
    for (const [text, end] of [
      ['OD 01.01.2024 DO 31.12.2024', '2024-12-31'], ['01.01- 31.12.2005 R.', '2005-12-31'], ['01.07.2010R.-30.06.2011R.', '2011-06-30'],
      ['1 STYCZNIA 2005 DO 31 GRUDNIA 2005R.', '2005-12-31'], ['2005 ROK', '2005-12-31'], ['ZA 2004 R.', '2004-12-31'],
      ['OD 01.01.2014 DO 31.12.2105', null], ['01.01.2105 - 31.12.2105', null], ['ROK 2027', null], ['', null],
    ] as const) expect(periodEnd(text, '2026-12-28'), text).toBe(end);
  });

  it('podaje ostatnie sprawozdanie i okres rozliczony wzmianką o braku obowiązku', () => {
    const d3 = { wzmiankiOZlozonychDokumentach: {
      wzmiankaOZlozeniuRocznegoSprawozdaniaFinansowego: [
        { dataZlozenia: '09.12.2023', zaOkresOdDo: 'OD 01.01.2022 DO 31.12.2022' },
        { dataZlozenia: '01.07.2023', zaOkresOdDo: 'OD 01.01.2022 DO 31.12.2022' },
        { dataZlozenia: '04.07.2022', zaOkresOdDo: 'OD 01.01.2021 DO 31.12.2021' },
      ],
      wzmiankaOBrakuObowiazkuSporzadzeniaZlozeniaRocznegoSprawozdaniaFinansowego: [{ zaOkresOdDo: 'OD 01.01.2023 DO 31.12.2023' }],
    } };
    expect(lastFilings(d3)).toEqual({ count: 3, lastEnd: '2022-12-31', lastFiled: '2023-07-01', coveredTo: '2023-12-31' });
    // najnowsza wzmianka z nieczytelnym okresem: nie wiadomo, za co jest rozliczona
    d3.wzmiankiOZlozonychDokumentach.wzmiankaOZlozeniuRocznegoSprawozdaniaFinansowego.push({ dataZlozenia: '01.07.2025', zaOkresOdDo: 'OD 01.01.2024 DO 31.12.2204' });
    expect(lastFilings(d3)).toMatchObject({ count: 4, lastEnd: '2022-12-31', coveredTo: null });
    expect(lastFilings({})).toEqual({ count: 0, lastEnd: null, lastFiled: null, coveredTo: null });
  });
});
