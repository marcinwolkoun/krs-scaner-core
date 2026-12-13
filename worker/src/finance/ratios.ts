/**
 * Wskaźniki finansowe (public.financial_ratio), formula_version = 1.
 * Ułamki: 0.123 = 12,3%. Null tam, gdzie wskaźnik nie ma sensu ekonomicznego.
 */
import type { FsSummary } from '../fs-parser/summarize.js';

export const FORMULA_VERSION = 1;

export interface Ratios {
  ros: number | null;
  operatingMargin: number | null;
  ebitdaMargin: number | null;
  roa: number | null;
  roe: number | null;
  currentRatio: number | null;
  quickRatio: number | null;
  cashRatio: number | null;
  debtRatio: number | null;
  equityRatio: number | null;
  netDebtToEbitda: number | null;
  interestCoverage: number | null;
  revenueGrowth: number | null;
  netProfitGrowth: number | null;
  ebitdaGrowth: number | null;
  usesAverageBase: boolean;
}

const div = (a: number | null, b: number | null): number | null =>
  a === null || b === null || b === 0 ? null : round6(a / b);
const avg = (a: number | null, b: number | null | undefined): number | null =>
  a === null ? null : b === null || b === undefined ? a : (a + b) / 2;
/** dynamika r/r; null przy bazie <= 0 (np. wzrost "ze straty do zysku" nie ma sensu procentowo) */
const growth = (cur: number | null, prev: number | null | undefined): number | null =>
  cur === null || prev === null || prev === undefined || prev <= 0 ? null : round6(cur / prev - 1);

export function computeRatios(cur: FsSummary, prev?: FsSummary | null): Ratios {
  const avgAssets = avg(cur.totalAssets, prev?.totalAssets);
  const avgEquity = avg(cur.equity, prev?.equity);
  const netDebt = cur.financialDebt === null ? null : cur.financialDebt - (cur.cash ?? 0);
  return {
    ros: div(cur.netProfit, cur.revenue),
    operatingMargin: div(cur.operatingProfit, cur.revenue),
    ebitdaMargin: div(cur.ebitda, cur.revenue),
    roa: div(cur.netProfit, avgAssets),
    roe: avgEquity !== null && avgEquity > 0 && (cur.equity ?? 0) > 0 ? div(cur.netProfit, avgEquity) : null,
    currentRatio: div(cur.currentAssets, cur.stLiabilities),
    quickRatio: cur.currentAssets === null ? null : div(cur.currentAssets - (cur.inventories ?? 0), cur.stLiabilities),
    cashRatio: div(cur.cash, cur.stLiabilities),
    debtRatio: div(cur.totalLiabilities, cur.totalAssets),
    equityRatio: div(cur.equity, cur.totalAssets),
    netDebtToEbitda: cur.ebitda !== null && cur.ebitda > 0 ? div(netDebt, cur.ebitda) : null,
    interestCoverage: cur.interestCosts ? div(cur.operatingProfit, cur.interestCosts) : null,
    revenueGrowth: growth(cur.revenue, prev?.revenue),
    netProfitGrowth: growth(cur.netProfit, prev?.netProfit),
    ebitdaGrowth: growth(cur.ebitda, prev?.ebitda),
    usesAverageBase: !!prev && prev.totalAssets !== null,
  };
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
