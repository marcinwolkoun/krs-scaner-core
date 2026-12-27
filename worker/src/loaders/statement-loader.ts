/**
 * Zapis sprawozdania: financial_statement + fs_line_item + fs_summary + financial_ratio.
 * Korekta sprawozdania za ten sam okres zastępuje poprzednie (is_effective = false).
 */
import type { ParsedStatement } from '../fs-parser/parse.js';
import { summarize, type FsSummary } from '../fs-parser/summarize.js';
import { computeRatios, FORMULA_VERSION } from '../finance/ratios.js';
import type { Sql } from './db.js';

const STATEMENT_OF = (code: string) => (code.startsWith('BS.') ? 'BS' : code.startsWith('PL.') ? 'PL' : code.startsWith('CF.') ? 'CF' : 'EQ');

export async function ensurePositions(sql: Sql, codes: string[]): Promise<Map<string, number>> {
  const existing = await sql<{ id: number; code: string }[]>`select id, code from public.fs_position where code in ${sql(codes)}`;
  const map = new Map(existing.map((r) => [r.code, r.id]));
  for (const code of codes.filter((c) => !map.has(c))) {
    // pozycja spoza słownika (np. nowa wersja XSD): zakładamy z kodem jako etykietą, do uzupełnienia
    const variant = code.startsWith('PL.POR.') ? 'comparative' : code.startsWith('PL.KALK.') ? 'calculation' : null;
    const [row] = await sql<{ id: number }[]>`
      insert into public.fs_position (code, statement, pl_variant, ordinal, name_pl)
      values (${code}, ${STATEMENT_OF(code)}, ${variant}, 100000, ${code})
      on conflict (code) do update set code = excluded.code returning id`;
    map.set(code, row!.id);
  }
  return map;
}

export function summaryRow(s: FsSummary) {
  return {
    revenue: s.revenue, operating_costs: s.operatingCosts, depreciation: s.depreciation, operating_profit: s.operatingProfit,
    ebitda: s.ebitda, ebitda_method: s.ebitdaMethod, financial_income: s.financialIncome, financial_costs: s.financialCosts,
    interest_costs: s.interestCosts, gross_profit: s.grossProfit, income_tax: s.incomeTax, net_profit: s.netProfit,
    total_assets: s.totalAssets, fixed_assets: s.fixedAssets, current_assets: s.currentAssets, inventories: s.inventories,
    st_receivables: s.stReceivables, cash: s.cash, equity: s.equity, share_capital: s.shareCapital, provisions: s.provisions,
    lt_liabilities: s.ltLiabilities, st_liabilities: s.stLiabilities, total_liabilities: s.totalLiabilities,
    financial_debt: s.financialDebt, cfo: s.cfo, cfi: s.cfi, cff: s.cff, capex: s.capex,
  };
}

export async function loadStatement(
  sql: Sql, entityId: string, p: ParsedStatement,
  opts: { rawDocumentId?: string | null; rdfDocumentId?: string | null; isCorrection?: boolean; source?: 'rdf' | 'mock' | 'manual' } = {},
): Promise<{ statementId: string; superseded: string | null }> {
  return sql.begin(async (tx) => {
    const t = tx as unknown as Sql;
    const [prev] = await t<{ id: string }[]>`
      select id from public.financial_statement
      where entity_id = ${entityId} and period_end = ${p.periodEnd} and is_consolidated = ${p.isConsolidated} and is_effective`;
    if (prev) await t`update public.financial_statement set is_effective = false where id = ${prev.id}`;

    const [st] = await t<{ id: string }[]>`
      insert into public.financial_statement (entity_id, period_start, period_end, schema_family, schema_code, schema_version,
        pl_variant, cf_method, amounts_unit, is_consolidated, is_correction, supersedes_id, rdf_document_id, raw_document_id,
        parse_status, parse_warnings, source)
      values (${entityId}, ${p.periodStart}, ${p.periodEnd}, ${p.schemaFamily}, ${p.schemaCode}, ${p.schemaVersion},
        ${p.plVariant}, ${p.cfMethod}, ${p.amountsUnit}, ${p.isConsolidated}, ${opts.isCorrection ?? !!prev}, ${prev?.id ?? null},
        ${opts.rdfDocumentId ?? null}, ${opts.rawDocumentId ?? null},
        ${p.warnings.length ? 'partial' : 'parsed'}, ${t.json(p.warnings)}, ${opts.source ?? 'rdf'})
      returning id`;
    const statementId = st!.id;

    const pos = await ensurePositions(t, p.lines.map((l) => l.code));
    const items = p.lines.map((l) => ({ statement_id: statementId, position_id: pos.get(l.code)!, value_current: l.current, value_prior: l.prior }));
    for (let i = 0; i < items.length; i += 500) await t`insert into public.fs_line_item ${t(items.slice(i, i + 500))}`;

    const cur = summarize(p.lines, 'current', p.schemaFamily);
    const months = monthsBetween(p.periodStart, p.periodEnd);
    const fiscalYear = Number(p.periodEnd.slice(0, 4));
    await t`insert into public.fs_summary ${t({ statement_id: statementId, entity_id: entityId, fiscal_year: fiscalYear, months, is_consolidated: p.isConsolidated, ...summaryRow(cur) })}`;

    // rok poprzedni: obowiązujące sprawozdanie z bazy, a gdy go brak – kolumna "rok poprzedni" z tego XML
    const [prevSummary] = await t<Record<string, number | null>[]>`
      select s.* from public.fs_summary s join public.financial_statement f on f.id = s.statement_id
      where s.entity_id = ${entityId} and s.fiscal_year = ${fiscalYear - 1} and f.is_effective and not f.is_consolidated limit 1`;
    const prior = prevSummary ? fromRow(prevSummary) : summarize(p.lines, 'prior', p.schemaFamily);
    const r = computeRatios(cur, prior);
    await t`insert into public.financial_ratio ${t({
      statement_id: statementId, entity_id: entityId, fiscal_year: fiscalYear,
      ros: r.ros, operating_margin: r.operatingMargin, ebitda_margin: r.ebitdaMargin, roa: r.roa, roe: r.roe,
      current_ratio: r.currentRatio, quick_ratio: r.quickRatio, cash_ratio: r.cashRatio, debt_ratio: r.debtRatio,
      equity_ratio: r.equityRatio, net_debt_to_ebitda: r.netDebtToEbitda, interest_coverage: r.interestCoverage,
      revenue_growth: r.revenueGrowth, net_profit_growth: r.netProfitGrowth, ebitda_growth: r.ebitdaGrowth,
      uses_average_base: r.usesAverageBase, formula_version: FORMULA_VERSION,
    })}`;

    if (!p.isConsolidated) {
      await t`update public.entity set latest_fiscal_year = ${fiscalYear}, latest_revenue = ${cur.revenue}
              where id = ${entityId} and (latest_fiscal_year is null or latest_fiscal_year <= ${fiscalYear})`;
    }
    return { statementId, superseded: prev?.id ?? null };
  });
}

function monthsBetween(a: string, b: string): number {
  const [y1, m1] = a.split('-').map(Number) as [number, number];
  const [y2, m2] = b.split('-').map(Number) as [number, number];
  return (y2 - y1) * 12 + (m2 - m1) + 1;
}

/** wiersz fs_summary (snake_case, numeric jako string) -> FsSummary */
export function fromRow(r: Record<string, unknown>): FsSummary {
  const n = (k: string) => (r[k] === null || r[k] === undefined ? null : Number(r[k]));
  return {
    revenue: n('revenue'), operatingCosts: n('operating_costs'), depreciation: n('depreciation'), operatingProfit: n('operating_profit'),
    ebitda: n('ebitda'), ebitdaMethod: (r['ebitda_method'] as FsSummary['ebitdaMethod']) ?? 'not_available',
    financialIncome: n('financial_income'), financialCosts: n('financial_costs'), interestCosts: n('interest_costs'),
    grossProfit: n('gross_profit'), incomeTax: n('income_tax'), netProfit: n('net_profit'), totalAssets: n('total_assets'),
    fixedAssets: n('fixed_assets'), currentAssets: n('current_assets'), inventories: n('inventories'), stReceivables: n('st_receivables'),
    cash: n('cash'), equity: n('equity'), shareCapital: n('share_capital'), provisions: n('provisions'), ltLiabilities: n('lt_liabilities'),
    stLiabilities: n('st_liabilities'), totalLiabilities: n('total_liabilities'), financialDebt: n('financial_debt'),
    cfo: n('cfo'), cfi: n('cfi'), cff: n('cff'), capex: n('capex'),
  };
}
