/**
 * Pozycje kanoniczne -> ujednolicone wielkości (public.fs_summary).
 * Reguły opisane w docs/ARCHITEKTURA.md, sekcja 4.
 */
import type { Layout, ParsedLine } from './parse.js';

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

export interface StatementLayout { bs: Layout; pl: Layout }

/** Numery pozycji rachunku zysków i strat we wzorach. Tablica = suma pozycji. `ebit: null` = liczymy z wyniku ze sprzedaży. */
interface PlMap { revenue: string[]; fallback?: string; costs: string[]; depreciation?: string; sales: string | null; otherInc?: string; otherCost?: string; ebit: string | null; finInc?: string; finCost?: string; interest?: string; gross?: string; tax: string; net: string }
export const PL_MAP: Record<Exclude<Layout, 'mikro' | 'op'>, { POR: PlMap; KALK: PlMap }> = {
  // przychody = produkty (A.I) + towary i materiały (A.IV), bez zmiany stanu produktów (A.II) i kosztu wytworzenia na własne potrzeby (A.III)
  inna: {
    POR: { revenue: ['A_I', 'A_IV'], fallback: 'A', costs: ['B'], depreciation: 'B_I', sales: 'C', ebit: 'F', finInc: 'G', finCost: 'H', interest: 'H_I', gross: 'I', tax: 'J', net: 'L' },
    KALK: { revenue: ['A'], costs: ['B', 'D', 'E'], sales: 'F', ebit: 'I', finInc: 'J', finCost: 'K', interest: 'K_I', gross: 'L', tax: 'M', net: 'O' },
  },
  // zał. 5: nie ma osobnej pozycji wyniku operacyjnego
  mala: {
    POR: { revenue: ['A_I'], fallback: 'A', costs: ['B'], depreciation: 'B_I', sales: 'C', otherInc: 'D', otherCost: 'E', ebit: null, finInc: 'F', finCost: 'G', interest: 'G_I', gross: 'H', tax: 'I', net: 'J' },
    KALK: { revenue: ['A'], costs: ['B', 'C', 'D'], sales: 'E', otherInc: 'F', otherCost: 'G', ebit: null, finInc: 'H', finCost: 'I', interest: 'I_I', gross: 'J', tax: 'K', net: 'L' },
  },
  skon: {
    POR: { revenue: ['A_I', 'A_IV'], fallback: 'A', costs: ['B'], depreciation: 'B_I', sales: 'C', ebit: 'F', finInc: 'G', finCost: 'H', interest: 'H_I', gross: 'N', tax: 'O', net: 'S' },
    KALK: { revenue: ['A'], costs: ['B', 'D', 'E'], sales: 'F', ebit: 'I', finInc: 'J', finCost: 'K', interest: 'K_I', gross: 'R', tax: 'S', net: 'W' },
  },
};

const FULL_DEBT = (p: string) => ['II', 'III'].flatMap((t) => ['A', 'B', 'C'].map((x) => `Pasywa_${p}_${t}_3_${x}`));
/** Numery pozycji bilansu. Bez `debt` wzór nie wyodrębnia długu finansowego. */
export const BS_MAP: Record<Layout, { inventories: string; receivables: string; cash: string[]; liabilities: string; capital: string; provisions: string; lt?: string; st?: string; debt: string[]; tradeReceivables: string[]; tradePayables: string[] }> = {
  inna: { inventories: 'Aktywa_B_I', receivables: 'Aktywa_B_II', cash: ['Aktywa_B_III_1_C', 'Aktywa_B_III'], liabilities: 'Pasywa_B', capital: 'Pasywa_A_I', provisions: 'Pasywa_B_I', lt: 'Pasywa_B_II', st: 'Pasywa_B_III', debt: FULL_DEBT('B'), tradeReceivables: ['Aktywa_B_II_1_A', 'Aktywa_B_II_2_A', 'Aktywa_B_II_3_A'], tradePayables: ['Pasywa_B_III_1_A', 'Pasywa_B_III_2_A', 'Pasywa_B_III_3_D'] },
  mala: { inventories: 'Aktywa_B_I', receivables: 'Aktywa_B_II', cash: ['Aktywa_B_III_A_1', 'Aktywa_B_III'], liabilities: 'Pasywa_B', capital: 'Pasywa_A_I', provisions: 'Pasywa_B_I', lt: 'Pasywa_B_II', st: 'Pasywa_B_III', debt: ['Pasywa_B_II_1', 'Pasywa_B_III_A'], tradeReceivables: ['Aktywa_B_II_A'], tradePayables: ['Pasywa_B_III_B'] },
  mikro: { inventories: 'Aktywa_B_1', receivables: 'Aktywa_B_2', cash: [], liabilities: 'Pasywa_B', capital: 'Pasywa_A_1', provisions: 'Pasywa_B_1', debt: ['Pasywa_B_2'], tradeReceivables: [], tradePayables: [] },
  op: { inventories: 'Aktywa_B_I', receivables: 'Aktywa_B_II', cash: ['Aktywa_B_III'], liabilities: 'Pasywa_B', capital: 'Pasywa_A_I', provisions: 'Pasywa_B_I', lt: 'Pasywa_B_II', st: 'Pasywa_B_III', debt: [], tradeReceivables: [], tradePayables: [] },
  skon: { inventories: 'Aktywa_B_I', receivables: 'Aktywa_B_II', cash: ['Aktywa_B_III_1_D', 'Aktywa_B_III'], liabilities: 'Pasywa_D', capital: 'Pasywa_A_I', provisions: 'Pasywa_D_I', lt: 'Pasywa_D_II', st: 'Pasywa_D_III', debt: FULL_DEBT('D'), tradeReceivables: ['Aktywa_B_II_1_A', 'Aktywa_B_II_2_A', 'Aktywa_B_II_3_A'], tradePayables: ['Pasywa_D_III_1_A', 'Pasywa_D_III_2_A', 'Pasywa_D_III_3_D'] },
};

/** `layout` decyduje o numeracji, bo ta sama litera znaczy co innego w każdym wzorze. */
export function summarize(lines: ParsedLine[], which: Pick = 'current', layout: StatementLayout = { bs: 'inna', pl: 'inna' }): FsSummary {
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
  const numbered = layout.pl === 'inna' || layout.pl === 'mala' || layout.pl === 'skon';
  if (numbered && (por || kalk)) {
    const v = por ? 'POR' : 'KALK';
    const c = PL_MAP[layout.pl as keyof typeof PL_MAP][v];
    const p = (code?: string) => (code ? g(`PL.${v}.${code}`) : null);
    const total = (codes: string[]) => sum(...codes.map((x) => `PL.${v}.${x}`));
    revenue = total(c.revenue) ?? p(c.fallback);
    operatingCosts = total(c.costs);
    plDep = p(c.depreciation);
    const sales = p(c.sales ?? undefined);
    ebit = c.ebit ? p(c.ebit) : sales === null ? null : round2(sales + (p(c.otherInc) ?? 0) - (p(c.otherCost) ?? 0));
    finInc = p(c.finInc);
    finCost = p(c.finCost);
    interest = p(c.interest);
    gross = p(c.gross);
    tax = p(c.tax);
    net = p(c.net);
  } else if (layout.pl === 'op') {
    // zał. 6 (organizacje pożytku publicznego): działalność statutowa i gospodarcza osobno
    revenue = sum('PL.OP.A', 'PL.OP.D');
    operatingCosts = sum('PL.OP.B', 'PL.OP.E', 'PL.OP.G');
    const core = g('PL.OP.H');
    ebit = core === null ? null : round2(core + (g('PL.OP.I') ?? 0) - (g('PL.OP.J') ?? 0));
    finInc = g('PL.OP.K');
    finCost = g('PL.OP.L');
    gross = g('PL.OP.M');
    tax = g('PL.OP.N');
    net = g('PL.OP.O');
  } else if ([...m.keys()].some((k) => k.startsWith('PL.MIKRO.'))) {
    // uproszczony rachunek mikrojednostki (zał. 4): A przychody ze zmianą stanu produktów (A_1), B koszty, E podatek, F wynik netto.
    // Pozostałe przychody i koszty (C, D) łączą działalność operacyjną z finansową, więc EBIT i EBITDA nie da się policzyć.
    const all = g('PL.MIKRO.A');
    revenue = all === null ? null : round2(all - (g('PL.MIKRO.A_1') ?? 0));
    plDep = g('PL.MIKRO.B_I');
    operatingCosts = g('PL.MIKRO.B');
    tax = g('PL.MIKRO.E');
    net = g('PL.MIKRO.F');
  }

  const cfDep = g(`${cf}.${layout.pl === 'skon' ? 'A_II_3' : 'A_II_1'}`);
  const depreciation = plDep ?? cfDep;
  const ebitdaMethod: EbitdaMethod = plDep !== null ? 'pl_depreciation' : cfDep !== null ? 'cf_depreciation' : 'not_available';
  const ebitda = ebit !== null && depreciation !== null ? round2(ebit + depreciation) : null;

  const b = BS_MAP[layout.bs];
  const bs = (code?: string) => (code ? g(`BS.${code}`) : null);
  // kredyty i pożyczki, dłużne papiery wartościowe i inne zobowiązania finansowe; małe i mikro podają tylko kredyty i pożyczki
  const financialDebt = sum(...b.debt.map((c) => `BS.${c}`));

  return {
    revenue, operatingCosts, depreciation, operatingProfit: ebit, ebitda, ebitdaMethod,
    financialIncome: finInc, financialCosts: finCost, interestCosts: interest,
    grossProfit: gross, incomeTax: tax, netProfit: net,
    totalAssets: first('BS.Aktywa'),
    fixedAssets: g('BS.Aktywa_A'),
    currentAssets: g('BS.Aktywa_B'),
    inventories: bs(b.inventories),
    stReceivables: bs(b.receivables),
    cash: first(...b.cash.map((c) => `BS.${c}`)),
    equity: g('BS.Pasywa_A'),
    shareCapital: bs(b.capital),
    provisions: bs(b.provisions),
    ltLiabilities: bs(b.lt),
    stLiabilities: bs(b.st),
    totalLiabilities: bs(b.liabilities),
    financialDebt,
    cfo: g(`${cf}.A_III`),
    cfi: g(`${cf}.B_III`),
    cff: g(`${cf}.C_III`),
    // nabycie WNiP i rzeczowych aktywów trwałych – w RPP ze znakiem ujemnym lub dodatnim zależnie od programu
    capex: g(`${cf}.B_II_1`) === null ? null : Math.abs(g(`${cf}.B_II_1`)!),
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
