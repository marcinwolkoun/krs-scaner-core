/**
 * Pozycje kanoniczne -> ujednolicone wielkości (public.fs_summary).
 * Reguły opisane w docs/ARCHITEKTURA.md, sekcja 4.
 */
import type { ParsedLine } from './parse.js';

export type EbitdaMethod = 'pl_depreciation' | 'cf_depreciation' | 'not_available';

export interface FsSummary {
  revenue: number | null;
  operatingCosts: number | null;
  depreciation: number | null;
  operatingProfit: number | null;
  ebitda: number | null;
  ebitdaMethod: EbitdaMethod;
  financialIncome: number | null;
  financialCosts: number | null;
  interestCosts: number | null;
  grossProfit: number | null;
  incomeTax: number | null;
  netProfit: number | null;
  totalAssets: number | null;
  fixedAssets: number | null;
  currentAssets: number | null;
  inventories: number | null;
  stReceivables: number | null;
  cash: number | null;
  equity: number | null;
  shareCapital: number | null;
  provisions: number | null;
  ltLiabilities: number | null;
  stLiabilities: number | null;
  totalLiabilities: number | null;
  financialDebt: number | null;
  cfo: number | null;
  cfi: number | null;
  cff: number | null;
  capex: number | null;
}

type Pick = 'current' | 'prior';

export function summarize(lines: ParsedLine[], which: Pick = 'current'): FsSummary {
  const m = new Map(lines.map((l) => [l.code, which === 'current' ? l.current : l.prior]));
  const g = (code: string): number | null => m.get(code) ?? null;
  const has = (code: string) => m.has(code) && m.get(code) !== null;
  const sum = (...codes: string[]): number | null => {
    const vals = codes.map(g).filter((v): v is number => v !== null);
    return vals.length ? round2(vals.reduce((a, b) => a + b, 0)) : null;
  };
  const first = (...codes: string[]): number | null => {
    for (const c of codes) if (has(c)) return g(c);
    return null;
  };

  const por = [...m.keys()].some((k) => k.startsWith('PL.POR.'));
  const kalk = [...m.keys()].some((k) => k.startsWith('PL.KALK.'));
  const cf = [...m.keys()].some((k) => k.startsWith('CF.POSR.')) ? 'CF.POSR' : 'CF.BEZP';

  let revenue: number | null = null, operatingCosts = null, plDep = null, ebit = null, finInc = null,
    finCost = null, interest = null, gross = null, tax = null, net = null;
  if (por) {
    // przychody netto ze sprzedaży = produkty (A.I) + towary i materiały (A.IV);
    // bez zmiany stanu produktów (A.II) i kosztu wytworzenia na własne potrzeby (A.III)
    revenue = has('PL.POR.A_I') || has('PL.POR.A_IV') ? sum('PL.POR.A_I', 'PL.POR.A_IV') : g('PL.POR.A');
    operatingCosts = g('PL.POR.B');
    plDep = g('PL.POR.B_I');
    ebit = g('PL.POR.F');
    finInc = g('PL.POR.G');
    finCost = g('PL.POR.H');
    interest = g('PL.POR.H_I');
    gross = g('PL.POR.I');
    tax = g('PL.POR.J');
    net = g('PL.POR.L');
  } else if (kalk) {
    revenue = g('PL.KALK.A');
    operatingCosts = sum('PL.KALK.B', 'PL.KALK.D', 'PL.KALK.E');
    ebit = g('PL.KALK.I');
    finInc = g('PL.KALK.J');
    finCost = g('PL.KALK.K');
    interest = g('PL.KALK.K_I');
    gross = g('PL.KALK.L');
    tax = g('PL.KALK.M');
    net = g('PL.KALK.O');
  }

  const cfDep = g(`${cf}.A_II_1`);
  const depreciation = plDep ?? cfDep;
  const ebitdaMethod: EbitdaMethod = plDep !== null ? 'pl_depreciation' : cfDep !== null ? 'cf_depreciation' : 'not_available';
  const ebitda = ebit !== null && depreciation !== null ? round2(ebit + depreciation) : null;

  // dług finansowy: kredyty i pożyczki, dłużne papiery wartościowe, inne zobowiązania
  // finansowe – długo- (B.II.3.a–c) i krótkoterminowe (B.III.3.a–c) wobec pozostałych jednostek
  const debtCodes = ['Pasywa_B_II_3_A', 'Pasywa_B_II_3_B', 'Pasywa_B_II_3_C', 'Pasywa_B_III_3_A', 'Pasywa_B_III_3_B', 'Pasywa_B_III_3_C'].map((c) => `BS.${c}`);
  const financialDebt = debtCodes.some(has) ? sum(...debtCodes) : null;

  return {
    revenue, operatingCosts, depreciation, operatingProfit: ebit, ebitda, ebitdaMethod,
    financialIncome: finInc, financialCosts: finCost, interestCosts: interest,
    grossProfit: gross, incomeTax: tax, netProfit: net,
    totalAssets: first('BS.Aktywa'),
    fixedAssets: g('BS.Aktywa_A'),
    currentAssets: g('BS.Aktywa_B'),
    inventories: g('BS.Aktywa_B_I'),
    stReceivables: g('BS.Aktywa_B_II'),
    cash: first('BS.Aktywa_B_III_1_C', 'BS.Aktywa_B_III'),
    equity: g('BS.Pasywa_A'),
    shareCapital: g('BS.Pasywa_A_I'),
    provisions: g('BS.Pasywa_B_I'),
    ltLiabilities: g('BS.Pasywa_B_II'),
    stLiabilities: g('BS.Pasywa_B_III'),
    totalLiabilities: g('BS.Pasywa_B'),
    financialDebt,
    cfo: g(`${cf}.A_III`),
    cfi: g(`${cf}.B_III`),
    cff: g(`${cf}.C_III`),
    // nabycie WNiP i rzeczowych aktywów trwałych – w RPP ze znakiem ujemnym lub dodatnim zależnie od programu
    capex: g(`${cf}.B_II_1`) === null ? null : Math.abs(g(`${cf}.B_II_1`)!),
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
