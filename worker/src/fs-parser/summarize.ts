/**
 * Pozycje kanoniczne -> ujednolicone wielkości (public.fs_summary).
 * Reguły opisane w docs/ARCHITEKTURA.md, sekcja 4.
 */
import type { ParsedLine, SchemaFamily } from './parse.js';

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

/** `family` decyduje o numeracji: małe jednostki (zał. 5 do ustawy o rachunkowości) mają inne litery niż pozostałe (zał. 1). */
export function summarize(lines: ParsedLine[], which: Pick = 'current', family: SchemaFamily = 'jednostka_inna'): FsSummary {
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
  if (family === 'jednostka_mala' && (por || kalk)) {
    // zał. 5: nie ma osobnej pozycji wyniku operacyjnego, liczymy go z wyniku ze sprzedaży i pozostałej działalności operacyjnej
    const p = por ? 'PL.POR' : 'PL.KALK';
    const k = por
      ? { sales: 'C', otherInc: 'D', otherCost: 'E', finInc: 'F', finCost: 'G', gross: 'H', tax: 'I', net: 'J' }
      : { sales: 'E', otherInc: 'F', otherCost: 'G', finInc: 'H', finCost: 'I', gross: 'J', tax: 'K', net: 'L' };
    revenue = por ? first('PL.POR.A_I', 'PL.POR.A') : g('PL.KALK.A');
    operatingCosts = por ? g('PL.POR.B') : sum('PL.KALK.B', 'PL.KALK.C', 'PL.KALK.D');
    plDep = por ? g('PL.POR.B_I') : null;
    const sales = g(`${p}.${k.sales}`);
    ebit = sales === null ? null : round2(sales + (g(`${p}.${k.otherInc}`) ?? 0) - (g(`${p}.${k.otherCost}`) ?? 0));
    finInc = g(`${p}.${k.finInc}`);
    finCost = g(`${p}.${k.finCost}`);
    interest = g(`${p}.${k.finCost}_I`);
    gross = g(`${p}.${k.gross}`);
    tax = g(`${p}.${k.tax}`);
    net = g(`${p}.${k.net}`);
  } else if (por) {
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

  const cfDep = g(`${cf}.A_II_1`);
  const depreciation = plDep ?? cfDep;
  const ebitdaMethod: EbitdaMethod = plDep !== null ? 'pl_depreciation' : cfDep !== null ? 'cf_depreciation' : 'not_available';
  const ebitda = ebit !== null && depreciation !== null ? round2(ebit + depreciation) : null;

  // dług finansowy: kredyty i pożyczki, dłużne papiery wartościowe, inne zobowiązania
  // finansowe – długo- (B.II.3.a–c) i krótkoterminowe (B.III.3.a–c) wobec pozostałych jednostek
  // Małe jednostki podają tylko kredyty i pożyczki (B.II.1 i B.III.a), mikrojednostki jedną kwotę (B, druga kreska).
  const debtCodes = (family === 'jednostka_mala' ? ['Pasywa_B_II_1', 'Pasywa_B_III_A'] : family === 'jednostka_mikro' ? ['Pasywa_B_2'] : ['Pasywa_B_II_3_A', 'Pasywa_B_II_3_B', 'Pasywa_B_II_3_C', 'Pasywa_B_III_3_A', 'Pasywa_B_III_3_B', 'Pasywa_B_III_3_C']).map((c) => `BS.${c}`);
  const financialDebt = debtCodes.some(has) ? sum(...debtCodes) : null;

  return {
    revenue, operatingCosts, depreciation, operatingProfit: ebit, ebitda, ebitdaMethod,
    financialIncome: finInc, financialCosts: finCost, interestCosts: interest,
    grossProfit: gross, incomeTax: tax, netProfit: net,
    totalAssets: first('BS.Aktywa'),
    fixedAssets: g('BS.Aktywa_A'),
    currentAssets: g('BS.Aktywa_B'),
    inventories: first('BS.Aktywa_B_I', 'BS.Aktywa_B_1'),
    stReceivables: first('BS.Aktywa_B_II', 'BS.Aktywa_B_2'),
    cash: family === 'jednostka_mala' ? first('BS.Aktywa_B_III_A_1', 'BS.Aktywa_B_III') : first('BS.Aktywa_B_III_1_C', 'BS.Aktywa_B_III'),
    equity: g('BS.Pasywa_A'),
    shareCapital: first('BS.Pasywa_A_I', 'BS.Pasywa_A_1'),
    provisions: first('BS.Pasywa_B_I', 'BS.Pasywa_B_1'),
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
