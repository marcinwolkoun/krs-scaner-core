import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseFinancialStatement } from '../src/fs-parser/parse.js';
import { summarize } from '../src/fs-parser/summarize.js';
import { computeRatios } from '../src/finance/ratios.js';

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');

describe('parseFinancialStatement – JednostkaInna, RZiS porównawczy, w złotych', () => {
  const p = parseFinancialStatement(fx('inna-porownawczy-pln.xml'));

  it('czyta nagłówek i identyfikatory', () => {
    expect(p.schemaCode).toBe('JednostkaInnaWZlotych');
    expect(p.schemaVersion).toBe('1-2');
    expect(p.schemaFamily).toBe('jednostka_inna');
    expect(p.amountsUnit).toBe(1);
    expect(p.periodStart).toBe('2025-01-01');
    expect(p.periodEnd).toBe('2025-12-31');
    expect(p.nip).toBe('5260250995');
    expect(p.krs).toBe('0000012345');
    expect(p.pkd).toBe('6201Z');
    expect(p.plVariant).toBe('comparative');
    expect(p.cfMethod).toBe('indirect');
  });

  it('mapuje pozycje na kody kanoniczne', () => {
    const codes = p.lines.map((l) => l.code);
    expect(codes).toContain('BS.Aktywa');
    expect(codes).toContain('BS.Pasywa_B_III_3_A');
    expect(codes).toContain('PL.POR.A_IV');
    expect(codes).toContain('CF.POSR.A_II_1');
    expect(p.lines.find((l) => l.code === 'BS.Aktywa')).toEqual({ code: 'BS.Aktywa', current: 10_000_000, prior: 8_000_000 });
  });

  it('liczy ujednolicone podsumowanie', () => {
    const s = summarize(p.lines);
    expect(s.revenue).toBe(20_000_000);            // A.I + A.IV, bez zmiany stanu produktów
    expect(s.operatingProfit).toBe(2_400_000);
    expect(s.depreciation).toBe(600_000);
    expect(s.ebitda).toBe(3_000_000);
    expect(s.ebitdaMethod).toBe('pl_depreciation');
    expect(s.netProfit).toBe(1_863_000);
    expect(s.cash).toBe(1_800_000);
    expect(s.financialDebt).toBe(2_000_000);       // 1,2 mln + 0,3 mln + 0,5 mln
    expect(s.interestCosts).toBe(120_000);
    expect(s.capex).toBe(1_100_000);
    expect(s.cfo).toBe(2_100_000);
  });

  it('liczy wskaźniki na średnich saldach', () => {
    const cur = summarize(p.lines, 'current');
    const prev = summarize(p.lines, 'prior');
    const r = computeRatios(cur, prev);
    expect(r.ros).toBeCloseTo(0.09315, 5);
    expect(r.ebitdaMargin).toBeCloseTo(0.15, 6);
    expect(r.roe).toBeCloseTo(1_863_000 / 4_500_000, 6);
    expect(r.roa).toBeCloseTo(1_863_000 / 9_000_000, 6);
    expect(r.currentRatio).toBeCloseTo(6 / 3.3, 6);
    expect(r.quickRatio).toBeCloseTo(5 / 3.3, 6);
    expect(r.netDebtToEbitda).toBeCloseTo(200_000 / 3_000_000, 6);
    expect(r.revenueGrowth).toBeCloseTo(20 / 16 - 1, 6);
    expect(r.usesAverageBase).toBe(true);
  });
});

describe('parseFinancialStatement – wariant kalkulacyjny w tysiącach', () => {
  const p = parseFinancialStatement(fx('inna-kalkulacyjny-tys.xml'));
  it('przelicza tysiące na złote i rozpoznaje wariant', () => {
    expect(p.amountsUnit).toBe(1000);
    expect(p.plVariant).toBe('calculation');
    const s = summarize(p.lines);
    expect(s.revenue).toBe(12_000_500);
    expect(s.netProfit).toBe(-500_000);
    expect(s.ebitda).toBeNull();
    expect(s.ebitdaMethod).toBe('not_available');
  });
  it('nie liczy ROE przy ujemnym kapitale i dynamiki od straty', () => {
    const r = computeRatios(summarize(p.lines), summarize(p.lines, 'prior'));
    expect(r.roe).toBeNull();
    expect(r.netProfitGrowth).toBeCloseTo(-6, 6);
    const r2 = computeRatios(summarize(p.lines, 'prior'), summarize(p.lines));
    expect(r2.netProfitGrowth).toBeNull();
  });
  it('odrzuca dokument, który nie jest e-sprawozdaniem', () => {
    expect(() => parseFinancialStatement('<foo><bar/></foo>')).toThrow();
  });
});
