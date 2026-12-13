/**
 * Generator seeda z realistycznymi danymi MOCK (supabase/seed.sql).
 * 24 fikcyjne spółki operacyjne z 3 branż (PKD 62.01.Z, 56.10.A, 41.20.Z)
 * + 3 holdingi, sprawozdania za lata 2022–2025, powiązania osobowo-kapitałowe,
 * historia wpisów KRS, status VAT, postępowanie z KRZ, flagi ryzyka.
 *
 * Identyfikatory są fikcyjne (KRS 00999xxxxx, NIP/REGON z prefiksem 999),
 * a wszystkie rekordy mają źródło 'mock'. Generator jest deterministyczny
 * (stałe ziarno), więc seed.sql nie zmienia się między uruchomieniami.
 *
 * Sprawozdania przechodzą przez te same funkcje co prawdziwe pliki z RDF
 * (summarize -> computeRatios), więc seed testuje też logikę finansową.
 */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { ParsedLine } from '../fs-parser/parse.js';
import { summarize } from '../fs-parser/summarize.js';
import { computeRatios, FORMULA_VERSION } from '../finance/ratios.js';
import { withNipChecksum, withRegonChecksum } from '../lib/identifiers.js';
import { FS_POSITIONS, PKD_2007 } from './dictionaries.js';
import { summaryRow } from '../loaders/statement-loader.js';

// ---------- deterministyczny PRNG ----------
function mulberry32(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(20261210);
const between = (a: number, b: number) => a + (b - a) * rnd();
const normal = (mu: number, sd: number) => {
  const u = 1 - rnd(), v = rnd();
  return mu + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
const r2 = (n: number) => Math.round(n * 100) / 100;
const uuid = (key: string) => {
  const h = createHash('sha1').update('krs-scaner-seed:' + key).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

// ---------- SQL ----------
const q = (v: unknown): string => {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'object') return `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
  return `'${String(v).replace(/'/g, "''")}'`;
};
const out: string[] = [];
const insert = (table: string, rows: Record<string, unknown>[]) => {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]!);
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200);
    out.push(`insert into ${table} (${cols.join(', ')}) values\n` + chunk.map((r) => `  (${cols.map((c) => q(r[c])).join(', ')})`).join(',\n') + ';');
  }
};

// ---------- branże ----------
type Industry = 'it' | 'gastro' | 'build';
const PROFILE: Record<Industry, {
  pkd: string; revenue: [number, number]; growth: [number, number]; ebitdaMargin: [number, number]; da: number;
  assetTurnover: number; fixedShare: number; invShare: number; equityRatio: [number, number]; debtShare: number; variantCalcShare: number;
}> = {
  it:     { pkd: '62.01.Z', revenue: [6e6, 140e6], growth: [0.12, 0.10], ebitdaMargin: [0.16, 0.07], da: 0.03, assetTurnover: 1.4, fixedShare: 0.25, invShare: 0.02, equityRatio: [0.55, 0.15], debtShare: 0.25, variantCalcShare: 0.4 },
  gastro: { pkd: '56.10.A', revenue: [2.5e6, 45e6], growth: [0.07, 0.08], ebitdaMargin: [0.11, 0.05], da: 0.05, assetTurnover: 1.8, fixedShare: 0.55, invShare: 0.06, equityRatio: [0.35, 0.15], debtShare: 0.45, variantCalcShare: 0.1 },
  build:  { pkd: '41.20.Z', revenue: [18e6, 420e6], growth: [0.04, 0.14], ebitdaMargin: [0.065, 0.04], da: 0.015, assetTurnover: 1.1, fixedShare: 0.2, invShare: 0.3, equityRatio: [0.38, 0.12], debtShare: 0.4, variantCalcShare: 0.5 },
};

const NAMES: Record<Industry, string[]> = {
  it: ['Kodwerk', 'Datanova Systems', 'Bitlinia', 'Softmost', 'Chmurex', 'Algorytmia', 'Nexum IT', 'Pixelwarta'],
  gastro: ['Smaki Wisły', 'Bistro Pod Lipą', 'Pierogarnia Mazurska', 'Zielona Patelnia', 'Dworcowa Kuchnia', 'Ramen Kraków', 'Gościniec Bałtycki', 'Kawiarnia Wolna'],
  build: ['Budomax Inwestycje', 'Murbet', 'Fundament Plus', 'Osiedla Warty', 'Konstruktor Śląsk', 'Dachpol Budownictwo', 'Gród Development', 'Stalbud Pomorze'],
};
const CITIES: [string, string, string, string][] = [ // miasto, województwo, TERYT, kod pocztowy
  ['Warszawa', 'mazowieckie', '14', '00-950'], ['Kraków', 'małopolskie', '12', '31-001'], ['Wrocław', 'dolnośląskie', '02', '50-001'],
  ['Poznań', 'wielkopolskie', '30', '60-001'], ['Gdańsk', 'pomorskie', '22', '80-001'], ['Katowice', 'śląskie', '24', '40-001'],
  ['Łódź', 'łódzkie', '10', '90-001'], ['Lublin', 'lubelskie', '06', '20-001'], ['Szczecin', 'zachodniopomorskie', '32', '70-001'],
  ['Olsztyn', 'warmińsko-mazurskie', '28', '10-001'],
];
const FIRST = ['Anna', 'Piotr', 'Katarzyna', 'Tomasz', 'Magdalena', 'Michał', 'Agnieszka', 'Paweł', 'Joanna', 'Krzysztof', 'Monika', 'Marcin', 'Ewa', 'Jakub', 'Aleksandra', 'Łukasz', 'Natalia', 'Bartosz', 'Zofia', 'Wojciech'];
const LAST_M = ['Nowak', 'Wiśniewski', 'Wójcik', 'Kowalczyk', 'Kamiński', 'Lewandowski', 'Zieliński', 'Szymański', 'Woźniak', 'Dąbrowski', 'Kozłowski', 'Jankowski', 'Mazur', 'Krawczyk', 'Piotrowski', 'Grabowski', 'Pawłowski', 'Michalski'];
const female = (first: string) => first.endsWith('a');
const lastFor = (first: string, base: string) => (female(first) ? base.replace(/ski$/, 'ska').replace(/cki$/, 'cka') : base);

// ---------- identyfikatory ----------
let seq = 0;
function ids() {
  for (;;) {
    seq++;
    const n = String(seq).padStart(3, '0');
    const nip = withNipChecksum(`999000${n}`);
    if (!nip) continue;
    return { krs: `0099900${n}`, nip, regon: withRegonChecksum(`99900${n}`) };
  }
}

// ---------- podmioty ----------
interface Co {
  id: string; krs: string; nip: string; regon: string; name: string; legalForm: 'sp_zoo' | 'sa'; industry: Industry | 'holding';
  city: (typeof CITIES)[number]; registeredAt: string; status: string; shareCapital: number; pkd: string;
}
const companies: Co[] = [];
const yearsBack = (y: number) => `${y}-${String(1 + Math.floor(rnd() * 12)).padStart(2, '0')}-${String(1 + Math.floor(rnd() * 28)).padStart(2, '0')}`;

for (const industry of ['it', 'gastro', 'build'] as const) {
  for (const base of NAMES[industry]) {
    const legalForm = rnd() < (industry === 'build' ? 0.4 : 0.2) ? 'sa' : 'sp_zoo';
    const i = ids();
    companies.push({
      id: uuid('entity:' + i.krs), ...i,
      name: `${base} ${legalForm === 'sa' ? 'Spółka Akcyjna' : 'Sp. z o.o.'}`.toUpperCase().replace('SP. Z O.O.', 'SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ'),
      legalForm, industry, city: pick(CITIES), registeredAt: yearsBack(Math.floor(between(2006, 2019))), status: 'active',
      shareCapital: legalForm === 'sa' ? pick([100_000, 500_000, 1_000_000, 2_500_000]) : pick([5_000, 50_000, 100_000, 250_000]),
      pkd: PROFILE[industry].pkd,
    });
  }
}
const holdings: Co[] = ['Wisła Capital', 'Grupa Orzeł Holding', 'Bałtyk Ventures'].map((base) => {
  const i = ids();
  return {
    id: uuid('entity:' + i.krs), ...i, name: `${base} Spółka z ograniczoną odpowiedzialnością`.toUpperCase(), legalForm: 'sp_zoo' as const,
    industry: 'holding' as const, city: pick(CITIES.slice(0, 5)), registeredAt: yearsBack(Math.floor(between(2005, 2012))), status: 'active',
    shareCapital: pick([500_000, 1_000_000]), pkd: '64.20.Z',
  };
});
// scenariusze ryzyka
const restructured = companies.find((c) => c.industry === 'build' && c.legalForm === 'sp_zoo') ?? companies.filter((c) => c.industry === 'build')[0]!;
restructured.status = 'in_restructuring';
const liquidated = companies.filter((c) => c.industry === 'gastro')[6]!;
liquidated.status = 'in_liquidation';
const lateFiler = companies.filter((c) => c.industry === 'it')[7]!;   // brak sprawozdania za 2025
const lossMaker = companies.filter((c) => c.industry === 'gastro')[3]!; // ujemny kapitał w 2025

const allEntities = [...companies, ...holdings];

// ---------- słowniki ----------
out.push('-- =====================================================================');
out.push('-- KRS Scaner :: seed (DANE MOCK, wygenerowane przez worker/src/seed/generate.ts)');
out.push('-- Nie edytuj ręcznie: zmień generator i uruchom `npm run seed:generate`.');
out.push('-- =====================================================================');
out.push('begin;');
out.push('\n-- PKD 2007 (wycinek)');
for (const p of PKD_2007) {
  out.push(`insert into public.pkd_code (version, code, level, section, parent_id, name) values ('2007', ${q(p.code)}, ${q(p.level)}, ${q(p.section)}, ${p.parent ? `(select id from public.pkd_code where version = '2007' and code = ${q(p.parent)})` : 'null'}, ${q(p.name)}) on conflict (version, code) do nothing;`);
}
out.push('select public.refresh_pkd_closure();');

out.push('\n-- Plan pozycji sprawozdań');
FS_POSITIONS.forEach(([code, parent, name, isTotal], i) => {
  const statement = code.slice(0, 2);
  const variant = code.startsWith('PL.POR.') ? 'comparative' : code.startsWith('PL.KALK.') ? 'calculation' : null;
  out.push(`insert into public.fs_position (code, statement, pl_variant, parent_id, ordinal, name_pl, is_total) values (${q(code)}, ${q(statement)}, ${q(variant)}, ${parent ? `(select id from public.fs_position where code = ${q(parent)})` : 'null'}, ${(i + 1) * 10}, ${q(name)}, ${isTotal}) on conflict (code) do update set name_pl = excluded.name_pl, parent_id = excluded.parent_id, ordinal = excluded.ordinal, is_total = excluded.is_total;`);
});

// ---------- finanse ----------
interface YearFin { year: number; lines: Map<string, number>; variant: 'comparative' | 'calculation' }
const finByCompany = new Map<string, YearFin[]>();

function buildYear(c: Co, year: number, revenue: number, variant: 'comparative' | 'calculation', prevEquity: number | null, prevCash: number | null, forceLoss: boolean): Map<string, number> {
  const p = PROFILE[c.industry as Industry];
  const margin = forceLoss ? -0.09 : Math.max(-0.05, normal(p.ebitdaMargin[0], p.ebitdaMargin[1] / 2));
  const ebitda = revenue * margin;
  const da = revenue * p.da * between(0.8, 1.2);
  const ebit = ebitda - da;
  const totalAssets = (revenue / p.assetTurnover) * between(0.85, 1.15);
  const finDebt = totalAssets * p.debtShare * between(0.3, 1.0);
  const interest = finDebt * between(0.06, 0.09);
  const finIncome = (prevCash ?? totalAssets * 0.1) * 0.02;
  const gross = ebit + finIncome - interest;
  const tax = gross > 0 ? gross * 0.19 : 0;
  const net = gross - tax;
  const equity = prevEquity === null ? totalAssets * Math.min(0.85, Math.max(0.1, normal(p.equityRatio[0], p.equityRatio[1]))) : prevEquity + net - Math.max(0, net) * 0.3; // 30% zysku na dywidendę
  const fixed = totalAssets * p.fixedShare;
  const current = totalAssets - fixed;
  const inventories = current * p.invShare * between(0.6, 1.4);
  const receivables = current * between(0.45, 0.65);
  const cash = Math.max(current - inventories - receivables, current * 0.03);
  const currentAdj = inventories + receivables + cash;
  const assets = fixed + currentAdj;
  const liabilities = assets - equity;
  const provisions = Math.max(0, liabilities * 0.04);
  const ltDebt = finDebt * 0.6;
  const stDebt = finDebt * 0.4;
  const ltLiab = ltDebt;
  const stLiab = liabilities - provisions - ltLiab;
  const L = new Map<string, number>();
  const set = (k: string, v: number) => L.set(k, r2(v));
  set('BS.Aktywa', assets); set('BS.Aktywa_A', fixed); set('BS.Aktywa_A_II', fixed * 0.8); set('BS.Aktywa_A_I', fixed * 0.2);
  set('BS.Aktywa_B', currentAdj); set('BS.Aktywa_B_I', inventories); set('BS.Aktywa_B_II', receivables);
  set('BS.Aktywa_B_III', cash); set('BS.Aktywa_B_III_1', cash); set('BS.Aktywa_B_III_1_C', cash);
  set('BS.Pasywa', assets); set('BS.Pasywa_A', equity); set('BS.Pasywa_A_I', c.shareCapital); set('BS.Pasywa_A_VI', net);
  set('BS.Pasywa_B', liabilities); set('BS.Pasywa_B_I', provisions);
  set('BS.Pasywa_B_II', ltLiab); set('BS.Pasywa_B_II_3', ltLiab); set('BS.Pasywa_B_II_3_A', ltDebt);
  set('BS.Pasywa_B_III', stLiab); set('BS.Pasywa_B_III_3', stLiab); set('BS.Pasywa_B_III_3_A', stDebt); set('BS.Pasywa_B_III_3_D', Math.max(0, stLiab - stDebt) * 0.7);
  if (variant === 'comparative') {
    const goods = c.industry === 'gastro' ? revenue * 0.15 : c.industry === 'build' ? revenue * 0.05 : revenue * 0.08;
    set('PL.POR.A', revenue); set('PL.POR.A_I', revenue - goods); set('PL.POR.A_IV', goods);
    set('PL.POR.B', revenue - ebit); set('PL.POR.B_I', da); set('PL.POR.B_VIII', goods * 0.8);
    set('PL.POR.C', ebit); set('PL.POR.F', ebit);
    set('PL.POR.G', finIncome); set('PL.POR.H', interest); set('PL.POR.H_I', interest);
    set('PL.POR.I', gross); set('PL.POR.J', tax); set('PL.POR.L', net);
  } else {
    const cogs = revenue - ebit - revenue * 0.12;
    set('PL.KALK.A', revenue); set('PL.KALK.B', cogs); set('PL.KALK.C', revenue - cogs);
    set('PL.KALK.D', revenue * 0.05); set('PL.KALK.E', revenue * 0.07); set('PL.KALK.F', ebit); set('PL.KALK.I', ebit);
    set('PL.KALK.J', finIncome); set('PL.KALK.K', interest); set('PL.KALK.K_I', interest);
    set('PL.KALK.L', gross); set('PL.KALK.M', tax); set('PL.KALK.O', net);
  }
  const capex = da * between(0.8, 1.8);
  set('CF.POSR.A_II_1', da); set('CF.POSR.A_III', net + da + normal(0, revenue * 0.02));
  set('CF.POSR.B_II_1', -capex); set('CF.POSR.B_III', -capex);
  set('CF.POSR.C_III', -Math.max(0, net) * 0.3);
  return L;
}

const statements: Record<string, unknown>[] = [];
const items: Record<string, unknown>[] = [];
const summaries: Record<string, unknown>[] = [];
const ratios: Record<string, unknown>[] = [];
const posCodes = new Set<string>();

for (const c of companies) {
  const p = PROFILE[c.industry as Industry];
  const variant = rnd() < p.variantCalcShare ? 'calculation' : 'comparative';
  let revenue = Math.exp(between(Math.log(p.revenue[0]), Math.log(p.revenue[1])));
  let prevEquity: number | null = null, prevCash: number | null = null;
  const years: YearFin[] = [];
  for (const year of [2021, 2022, 2023, 2024, 2025]) {
    if (year > 2021) revenue *= 1 + (c === restructured && year >= 2024 ? -0.22 : normal(p.growth[0], p.growth[1]));
    const forceLoss = (c === lossMaker && year >= 2024) || (c === restructured && year >= 2024);
    const L = buildYear(c, year, revenue, variant, prevEquity, prevCash, forceLoss);
    if (c === lossMaker && year === 2025) { // ujemny kapitał własny
      const eq = -Math.abs(L.get('BS.Aktywa')!) * 0.08;
      L.set('BS.Pasywa_B', r2(L.get('BS.Aktywa')! - eq)); L.set('BS.Pasywa_A', r2(eq));
      L.set('BS.Pasywa_B_III', r2(L.get('BS.Pasywa_B')! - L.get('BS.Pasywa_B_I')! - L.get('BS.Pasywa_B_II')!));
      L.set('BS.Pasywa_B_III_3', L.get('BS.Pasywa_B_III')!);
    }
    prevEquity = L.get('BS.Pasywa_A')!; prevCash = L.get('BS.Aktywa_B_III_1_C')!;
    years.push({ year, lines: L, variant });
  }
  finByCompany.set(c.id, years);

  for (let i = 1; i < years.length; i++) {
    const y = years[i]!, prev = years[i - 1]!;
    if (c === lateFiler && y.year === 2025) continue;
    if (c === liquidated && y.year === 2025) continue;
    const sid = uuid(`fs:${c.krs}:${y.year}`);
    const lines: ParsedLine[] = [...y.lines.entries()].map(([code, current]) => ({ code, current, prior: prev.lines.get(code) ?? null }));
    lines.forEach((l) => posCodes.add(l.code));
    statements.push({
      id: sid, entity_id: c.id, period_start: `${y.year}-01-01`, period_end: `${y.year}-12-31`,
      schema_family: c.industry === 'gastro' && c.legalForm === 'sp_zoo' && y.lines.get('BS.Aktywa')! < 8e6 ? 'jednostka_mala' : 'jednostka_inna',
      schema_code: 'JednostkaInnaWZlotych', schema_version: y.year >= 2025 ? '1-3' : '1-2',
      pl_variant: y.variant, cf_method: 'indirect', amounts_unit: 1, is_consolidated: false, is_correction: false,
      approved_at: `${y.year + 1}-06-${String(10 + Math.floor(rnd() * 18)).padStart(2, '0')}`,
      filed_at: `${y.year + 1}-07-${String(1 + Math.floor(rnd() * 14)).padStart(2, '0')}`,
      going_concern: !(c === restructured && y.year >= 2024),
      rdf_document_id: `MOCK-${c.krs}-${y.year}`, parse_status: 'parsed', parse_warnings: [], source: 'mock',
    });
    for (const l of lines) items.push({ statement_id: sid, position_code: l.code, value_current: l.current, value_prior: l.prior });
    const cur = summarize(lines, 'current');
    const prior = summarize(lines, 'prior');
    summaries.push({ statement_id: sid, entity_id: c.id, fiscal_year: y.year, months: 12, is_consolidated: false, ...summaryRow(cur) });
    const r = computeRatios(cur, prior);
    ratios.push({
      statement_id: sid, entity_id: c.id, fiscal_year: y.year, ros: r.ros, operating_margin: r.operatingMargin, ebitda_margin: r.ebitdaMargin,
      roa: r.roa, roe: r.roe, current_ratio: r.currentRatio, quick_ratio: r.quickRatio, cash_ratio: r.cashRatio, debt_ratio: r.debtRatio,
      equity_ratio: r.equityRatio, net_debt_to_ebitda: r.netDebtToEbitda, interest_coverage: r.interestCoverage,
      revenue_growth: r.revenueGrowth, net_profit_growth: r.netProfitGrowth, ebitda_growth: r.ebitdaGrowth,
      uses_average_base: r.usesAverageBase, formula_version: FORMULA_VERSION,
    });
  }
}

// ---------- podmioty: insert ----------
out.push('\n-- Podmioty (fikcyjne)');
insert('public.entity', allEntities.map((c) => {
  const last = finByCompany.get(c.id)?.filter((y) => !(c === lateFiler && y.year === 2025) && !(c === liquidated && y.year === 2025)).at(-1);
  const rev = last ? (last.lines.get('PL.POR.A_I') !== undefined ? last.lines.get('PL.POR.A_I')! + last.lines.get('PL.POR.A_IV')! : last.lines.get('PL.KALK.A')!) : null;
  return {
    id: c.id, registry: 'krs_p', krs: c.krs, nip: c.nip, regon: c.regon, country: 'PL', name: c.name, legal_form: c.legalForm,
    status: c.status, registered_at: c.registeredAt, share_capital: c.shareCapital, share_capital_paid: c.shareCapital,
    voivodeship: c.city[1], county: c.city[0], municipality: c.city[0], city: c.city[0], postal_code: c.city[3],
    street: `ul. ${pick(['Polna', 'Leśna', 'Słoneczna', 'Krótka', 'Szkolna', 'Ogrodowa', 'Lipowa', 'Kwiatowa'])}`,
    building_no: String(1 + Math.floor(rnd() * 120)), teryt_voiv: c.city[2],
    latest_fiscal_year: last?.year ?? null, latest_revenue: rev === null ? null : r2(rev),
  };
}));
out.push(`update public.entity e set primary_pkd_id = p.id from public.pkd_code p where p.version = '2007' and e.krs like '00999%' and p.code = case\n${allEntities.map((c) => `  when e.krs = '${c.krs}' then '${c.pkd}'`).join('\n')}\nend;`);
for (const c of allEntities) {
  const codes = [[c.pkd, true]] as [string, boolean][];
  if (c.industry === 'it') codes.push(['62.02.Z', false]);
  for (const [code, primary] of codes) {
    out.push(`insert into public.entity_pkd (entity_id, pkd_id, is_primary, source, valid_from) select ${q(c.id)}, id, ${primary}, 'mock', ${q(c.registeredAt)} from public.pkd_code where version = '2007' and code = ${q(code)};`);
  }
}
insert('public.entity_representation', allEntities.map((c) => ({
  entity_id: c.id, body_name: 'ZARZĄD',
  representation_rule: rnd() < 0.5 ? 'Do reprezentowania spółki upoważniony jest każdy członek zarządu samodzielnie.' : 'Do reprezentowania spółki wymagane jest współdziałanie dwóch członków zarządu albo członka zarządu łącznie z prokurentem.',
})));

// ---------- osoby i powiązania ----------
interface P { id: string; first: string; last: string }
const people: P[] = [];
for (let i = 0; i < 38; i++) {
  const first = FIRST[i % FIRST.length]!;
  const last = lastFor(first, LAST_M[(i * 7) % LAST_M.length]!);
  if (people.some((p) => p.first === first && p.last === last)) continue;
  people.push({ id: uuid(`person:${i}`), first, last });
}
const rel: Record<string, unknown>[] = [];
const addRel = (r: Record<string, unknown>) => rel.push({
  id: uuid(`rel:${rel.length}`), holder_person_id: null, holder_entity_id: null, function_title: null, shares_count: null, shares_value: null,
  ownership_pct: null, is_sole_shareholder: false, bo_control_type: null, bo_description: null, valid_from: null, valid_to: null,
  source: 'mock', source_ref: null, ...r,
});

// "seryjni" członkowie zarządów i inwestorzy – zasiadają w kilku spółkach, żeby graf miał 2. stopień powiązań
const serial = people.slice(0, 6);
let pi = 6;
const nextPerson = () => people[pi++ % people.length]!;

holdings.forEach((h, i) => {
  const owner = serial[i]!;
  addRel({ target_entity_id: h.id, holder_person_id: owner.id, role: 'shareholder', ownership_pct: 100, is_sole_shareholder: true, shares_count: h.shareCapital / 50, shares_value: h.shareCapital, valid_from: h.registeredAt });
  addRel({ target_entity_id: h.id, holder_person_id: owner.id, role: 'board_president', function_title: 'PREZES ZARZĄDU', valid_from: h.registeredAt });
  addRel({ target_entity_id: h.id, holder_person_id: owner.id, role: 'beneficial_owner', ownership_pct: 100, bo_control_type: 'direct', bo_description: 'Udziały bezpośrednie 100%', valid_from: '2019-10-13' });
});

companies.forEach((c, idx) => {
  const hIdx = c.industry === 'it' ? 0 : c.industry === 'gastro' ? 1 : 2;
  const holding = holdings[hIdx]!;
  const president = idx % 4 === 0 ? serial[(idx / 4) % serial.length]! : nextPerson();
  const member = rnd() < 0.6 ? nextPerson() : null;
  addRel({ target_entity_id: c.id, holder_person_id: president.id, role: 'board_president', function_title: 'PREZES ZARZĄDU', valid_from: c.registeredAt });
  if (member) addRel({ target_entity_id: c.id, holder_person_id: member.id, role: 'board_member', function_title: pick(['WICEPREZES ZARZĄDU', 'CZŁONEK ZARZĄDU']), valid_from: yearsBack(2021) });
  // były członek zarządu (historia)
  if (rnd() < 0.5) addRel({ target_entity_id: c.id, holder_person_id: nextPerson().id, role: 'board_member', function_title: 'CZŁONEK ZARZĄDU', valid_from: c.registeredAt, valid_to: yearsBack(2022) });
  if (c.legalForm === 'sa') {
    for (let k = 0; k < 3; k++) addRel({ target_entity_id: c.id, holder_person_id: (k === 0 ? serial[(idx + 2) % serial.length]! : nextPerson()).id, role: 'supervisory_board', function_title: k === 0 ? 'PRZEWODNICZĄCY RADY NADZORCZEJ' : 'CZŁONEK RADY NADZORCZEJ', valid_from: yearsBack(2020) });
  }
  if (rnd() < 0.3) addRel({ target_entity_id: c.id, holder_person_id: nextPerson().id, role: 'proxy', function_title: 'PROKURA SAMODZIELNA', valid_from: yearsBack(2023) });

  // struktura właścicielska: holding większościowy albo założyciele
  const holdingPct = idx % 3 === 0 ? 100 : idx % 3 === 1 ? Math.round(between(51, 80)) : Math.round(between(10, 35));
  if (c.legalForm === 'sp_zoo' || holdingPct === 100) {
    addRel({ target_entity_id: c.id, holder_entity_id: holding.id, role: 'shareholder', ownership_pct: holdingPct, is_sole_shareholder: holdingPct === 100, shares_value: r2(c.shareCapital * holdingPct / 100), shares_count: Math.round(c.shareCapital * holdingPct / 100 / 50), valid_from: yearsBack(2018) });
    if (holdingPct < 100) {
      const rest = 100 - holdingPct;
      addRel({ target_entity_id: c.id, holder_person_id: president.id, role: 'shareholder', ownership_pct: rest, shares_value: r2(c.shareCapital * rest / 100), shares_count: Math.round(c.shareCapital * rest / 100 / 50), valid_from: c.registeredAt });
      if (rest >= 25) addRel({ target_entity_id: c.id, holder_person_id: president.id, role: 'beneficial_owner', ownership_pct: rest, bo_control_type: 'direct', bo_description: `Udziały bezpośrednie ${rest}%`, valid_from: '2019-10-13' });
    }
  }
  // beneficjent pośredni przez holding (gdy holding ma >= 25%)
  if (holdingPct >= 25 && (c.legalForm === 'sp_zoo' || holdingPct === 100)) {
    addRel({ target_entity_id: c.id, holder_person_id: serial[hIdx]!.id, role: 'beneficial_owner', ownership_pct: holdingPct, bo_control_type: 'indirect', bo_description: `Pośrednio przez ${holding.name} (${holdingPct}%)`, valid_from: '2019-10-13' });
  }
});
// powiązanie międzybranżowe: holding IT ma mniejszościowy pakiet w spółce budowlanej
const crossTarget = companies.find((c) => c.industry === 'build' && c.legalForm === 'sp_zoo' && c !== restructured)!;
addRel({ target_entity_id: crossTarget.id, holder_entity_id: holdings[0]!.id, role: 'shareholder', ownership_pct: 15, shares_value: r2(crossTarget.shareCapital * 0.15), valid_from: '2023-05-10' });

out.push('\n-- Osoby (fikcyjne; identity_key bez PESEL)');
insert('public.person', people.map((p) => ({
  id: p.id, first_name: p.first, second_names: null, last_name: p.last,
  identity_key: `${p.first.toLowerCase()}||${p.last.toLowerCase()}|mock`, identity_confidence: 1, citizenship: 'PL', data_origin: 'mock',
})));
out.push('\n-- Powiązania osobowo-kapitałowe');
insert('public.relationship', rel);

// ---------- historia KRS ----------
const entries: Record<string, unknown>[] = [];
const changes: Record<string, unknown>[] = [];
for (const c of allEntities) {
  const n = 2 + Math.floor(rnd() * 5);
  const regYear = Number(c.registeredAt.slice(0, 4));
  const dates = [c.registeredAt, ...Array.from({ length: n - 1 }, () => yearsBack(Math.floor(between(Math.max(regYear + 1, 2018), 2026.9))))].sort();
  dates.forEach((d, i) => {
    const kind = i === 0 ? 'registration' : pick(['board', 'address', 'capital', 'pkd', 'proxy', 'board'] as const);
    const summary = kind === 'registration' ? 'Rejestracja podmiotu w KRS'
      : kind === 'board' ? 'Zmiana w składzie zarządu'
      : kind === 'address' ? 'Zmiana adresu siedziby'
      : kind === 'capital' ? 'Podwyższenie kapitału zakładowego'
      : kind === 'pkd' ? 'Zmiana przedmiotu działalności (PKD)'
      : 'Ustanowienie prokury';
    entries.push({ id_key: `${c.krs}:${i + 1}`, entity_id: c.id, entry_no: i + 1, entry_date: d, court: 'SĄD REJONOWY (DANE MOCK)', case_signature: `MOCK/${c.krs}/${i + 1}`, summary });
    if (kind !== 'registration') {
      changes.push({ entry_key: `${c.krs}:${i + 1}`, entity_id: c.id, section: kind === 'pkd' ? 3 : kind === 'board' || kind === 'proxy' ? 2 : 1, category: kind, field_path: `mock.${kind}`, change_type: 'modified', old_value: null, new_value: { opis: summary } });
    }
  });
}
out.push('\n-- Wpisy KRS (oś czasu)');
for (const e of entries) out.push(`insert into public.krs_entry (entity_id, entry_no, entry_date, court, case_signature, summary) values (${q(e.entity_id)}, ${e.entry_no}, ${q(e.entry_date)}, ${q(e.court)}, ${q(e.case_signature)}, ${q(e.summary)});`);
for (const ch of changes) {
  const [krs, no] = String(ch.entry_key).split(':');
  out.push(`insert into public.krs_change (entry_id, entity_id, section, category, field_path, change_type, old_value, new_value) select k.id, ${q(ch.entity_id)}, ${ch.section}, ${q(ch.category)}, ${q(ch.field_path)}, 'modified', null, ${q(ch.new_value)} from public.krs_entry k join public.entity e on e.id = k.entity_id where e.krs = ${q(krs)} and k.entry_no = ${no};`);
}

// ---------- sprawozdania ----------
out.push('\n-- Sprawozdania finansowe 2022–2025 (MOCK)');
insert('public.financial_statement', statements);
out.push('\n-- Pozycje sprawozdań');
// pozycje przez kod (lookup id) – tymczasowa tabela dla wydajności
out.push('create temp table _li (statement_id uuid, position_code text, value_current numeric, value_prior numeric) on commit drop;');
insert('_li', items);
out.push('insert into public.fs_line_item (statement_id, position_id, value_current, value_prior) select l.statement_id, p.id, l.value_current, l.value_prior from _li l join public.fs_position p on p.code = l.position_code;');
insert('public.fs_summary', summaries);
insert('public.financial_ratio', ratios);

// ---------- VAT, KRZ, ryzyka ----------
out.push('\n-- Biała Lista VAT (MOCK)');
insert('public.vat_check', allEntities.map((c) => ({
  entity_id: c.id, checked_at: '2026-12-10T08:00:00Z', as_of_date: '2026-12-10',
  status: c === liquidated ? 'not_registered' : 'active',
  registration_date: c.registeredAt, removal_date: c === liquidated ? '2026-09-30' : null,
  removal_basis: c === liquidated ? 'Art. 96 ust. 9 pkt 1 (MOCK)' : null, restoration_date: null, mf_request_id: `MOCK-${c.krs}`,
})));
insert('public.bank_account', allEntities.map((c) => ({
  entity_id: c.id, iban: `PL${String(10 + Math.floor(rnd() * 89))}10900000${c.nip}${String(Math.floor(rnd() * 1e6)).padStart(6, '0')}`,
  is_virtual: false, first_seen: '2024-01-02', last_seen: '2026-12-10',
})));
out.push('\n-- KRZ (MOCK)');
insert('public.insolvency_proceeding', [{
  id: uuid('krz:1'), entity_id: restructured.id, proceeding_type: 'accelerated_arrangement', case_signature: 'MOCK/GR1R/123/2026',
  court: 'Sąd Rejonowy (MOCK), Wydział Gospodarczy dla spraw upadłościowych i restrukturyzacyjnych', status: 'opened', opened_at: '2026-03-16',
  closed_at: null, receiver_name: 'Nadzorca sądowy (MOCK)', source_url: null,
}]);
insert('public.risk_flag', [
  { entity_id: restructured.id, flag: 'krz_restructuring', severity: 'high', source: 'mock', raised_at: '2026-03-16T00:00:00Z', details: { sygnatura: 'MOCK/GR1R/123/2026' } },
  { entity_id: restructured.id, flag: 'going_concern_doubt', severity: 'medium', source: 'mock', raised_at: '2025-07-10T00:00:00Z', details: { rok: 2024 } },
  { entity_id: liquidated.id, flag: 'in_liquidation', severity: 'high', source: 'mock', raised_at: '2026-08-01T00:00:00Z', details: {} },
  { entity_id: liquidated.id, flag: 'vat_not_registered', severity: 'high', source: 'mock', raised_at: '2026-09-30T00:00:00Z', details: {} },
  { entity_id: lateFiler.id, flag: 'missing_financials', severity: 'medium', source: 'mock', raised_at: '2026-10-16T00:00:00Z', details: { rok: 2025 } },
  { entity_id: lossMaker.id, flag: 'negative_equity', severity: 'high', source: 'mock', raised_at: '2026-07-10T00:00:00Z', details: { rok: 2025 } },
].map((f) => ({ ...f, cleared_at: null })));

out.push('\n-- Zdarzenia do monitoringu (MOCK)');
insert('public.entity_event', [
  { entity_id: restructured.id, occurred_at: '2026-03-16T10:00:00Z', kind: 'krz', title: 'Otwarcie przyspieszonego postępowania układowego', payload: {} },
  { entity_id: liquidated.id, occurred_at: '2026-08-01T10:00:00Z', kind: 'krs_change', title: 'Otwarcie likwidacji', payload: {} },
  { entity_id: liquidated.id, occurred_at: '2026-09-30T10:00:00Z', kind: 'vat_status', title: 'Wykreślenie z rejestru VAT', payload: {} },
  ...companies.filter((c) => c !== lateFiler && c !== liquidated).slice(0, 6).map((c) => ({ entity_id: c.id, occurred_at: '2026-07-14T10:00:00Z', kind: 'new_financials', title: 'Nowe sprawozdanie finansowe za 2025', payload: { rok: 2025 } })),
]);

out.push('\n-- Mnożniki sektorowe: WARTOŚCI PRZYKŁADOWE do testów kalkulatora, nie do decyzji inwestycyjnych');
for (const [code, evE, evS, pe] of [['62', 9.5, 1.6, 16.0], ['56', 6.5, 0.9, 13.0], ['41', 5.5, 0.45, 9.0]] as const) {
  out.push(`insert into public.sector_multiple (pkd_id, as_of_date, source, ev_ebitda, ev_sales, pe, sample_size, illiquidity_discount_default, notes) select id, '2026-12-01', 'manual', ${evE}, ${evS}, ${pe}, null, 0.25, 'Wartości przykładowe (MOCK) – do zastąpienia benchmarkiem z GPW/Damodarana' from public.pkd_code where version = '2007' and code = '${code}';`);
}

out.push('\n-- Agregaty branżowe');
for (const y of [2022, 2023, 2024, 2025]) out.push(`select public.compute_pkd_aggregates(${y}::smallint);`);
out.push('commit;');

const target = process.argv[2] ?? '../supabase/seed.sql';
writeFileSync(target, out.join('\n') + '\n');
console.log(`seed: ${allEntities.length} podmiotów, ${people.length} osób, ${rel.length} powiązań, ${statements.length} sprawozdań, ${items.length} pozycji -> ${target}`);
