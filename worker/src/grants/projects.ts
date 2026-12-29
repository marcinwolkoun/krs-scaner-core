/**
 * Dotacje przyznane: „Lista projektów realizowanych z Funduszy Europejskich w Polsce w latach 2021–2027” (MFiPR,
 * CSV aktualizowany co miesiąc, ~150 MB). Lista nie ma NIP beneficjenta, więc spółki dopasowujemy po nazwie,
 * sprowadzonej do jednej postaci (bez znaków diakrytycznych, interpunkcji i z rozwiniętymi skrótami form prawnych).
 * Zapisujemy tylko projekty beneficjentów, których nazwa jednoznacznie wskazuje jedną spółkę z bazy. Pozostałe
 * (w tym osoby fizyczne prowadzące działalność) nie są zapisywane ani wypisywane w logach (repo i logi są publiczne).
 */
import { parsePlAmount } from '../lib/pl.js';
import { cellDate } from './calls.js';

/** Wspólna postać nazwy spółki z KRS i nazwy beneficjenta. */
export function canonName(raw: string): string {
  let s = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[łŁ]/g, 'l').toLowerCase();
  s = ` ${s.replace(/[^a-z0-9]+/g, ' ').trim()} `;
  s = s
    .replace(/ sp z o o | sp z oo | spolka z o o | sp zoo | spzoo /g, ' spolka z ograniczona odpowiedzialnoscia ')
    .replace(/ s k a $/, ' spolka komandytowo akcyjna ')
    .replace(/ sp k $| spk $/, ' spolka komandytowa ')
    .replace(/ sp j $/, ' spolka jawna ')
    .replace(/ sp p $/, ' spolka partnerska ')
    .replace(/ p s a $/, ' prosta spolka akcyjna ')
    .replace(/ s a $/, ' spolka akcyjna ')
    .replace(/ w (likwidacji|upadlosci|restrukturyzacji) $/, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

/** Indeks nazwa -> id spółki; nazwy wspólne dla kilku spółek są pomijane (null), żeby nie przypisać cudzej dotacji. */
export class NameIndex {
  private map = new Map<string, string | null>();
  add(name: string, id: string) {
    const k = canonName(name);
    if (k.length < 4) return;
    const prev = this.map.get(k);
    this.map.set(k, prev === undefined || prev === id ? id : null);
  }
  get(name: string): string | null { return this.map.get(canonName(name)) ?? null; }
  get size() { return this.map.size; }
}

/** Strumieniowy parser CSV (separator ;, pola w cudzysłowach z "" i znakami nowej linii). */
export async function* csvRows(chunks: AsyncIterable<string>, sep = ';'): AsyncGenerator<string[]> {
  let field = '', row: string[] = [], quoted = false, pendingQuote = false;
  for await (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i]!;
      if (pendingQuote) {
        pendingQuote = false;
        if (ch === '"') { field += '"'; continue; }
        quoted = false; // koniec pola w cudzysłowie, znak przetwarzamy niżej
      }
      if (quoted) {
        if (ch === '"') pendingQuote = true; else field += ch;
        continue;
      }
      if (ch === '"' && field === '') quoted = true;
      else if (ch === sep) { row.push(field); field = ''; }
      else if (ch === '\n') { row.push(field.replace(/\r$/, '')); yield row; row = []; field = ''; }
      else field += ch;
    }
  }
  if (field !== '' || row.length) { row.push(field.replace(/\r$/, '')); yield row; }
}

export interface GrantProject {
  contractNo: string;
  entityId: string;
  title: string;
  program: string | null;
  fund: string | null;
  priority: string | null;
  measure: string | null;
  totalValue: number | null;
  euAmount: number | null;
  euRate: number | null;
  voivodeships: string[];
  startsOn: string | null;
  endsOn: string | null;
  period: string;
  /** waluta kwot: lista MFiPR 2021–2027 podaje złote, Kohesio (2014–2020) euro */
  currency: 'PLN' | 'EUR';
  /** jak przypisaliśmy beneficjenta do spółki */
  matchedBy: 'nip' | 'name';
}

type Col = 'title' | 'contract' | 'beneficiary' | 'fund' | 'program' | 'priority' | 'measure' | 'total' | 'rate' | 'eu' | 'location' | 'start' | 'end';
const COLS: [Col, RegExp][] = [
  // 2021–2027 (CSV) i 2014–2020 (XLSX) nazywają część kolumn inaczej
  ['title', /^(nazwa|tytuł) projektu/], ['contract', /^numer umowy/], ['beneficiary', /^(nazwa beneficjenta|beneficjent$)/],
  ['fund', /^fundusz/], ['program', /^program/], ['priority', /^(priorytet|oś priorytetowa)/], ['measure', /^działanie/],
  ['total', /^(wartość (projektu|ogółem|całkowita)|całkowita wartość)/], ['rate', /^(poziom unijnego|unijny poziom|poziom dofinansowania)/],
  ['eu', /^(dofinansowanie (z )?ue|dofinansowanie unijne|współfinansowanie ue)/], ['location', /^(miejsce realizacji|lokalizacja)/],
  ['start', /^data rozpocz/], ['end', /^data zako/],
];

/** Kolumny z wiersza nagłówka (pierwszy wiersz pliku to tytuł zestawienia). */
export function projectColumns(header: string[]): Partial<Record<Col, number>> | null {
  const cols: Partial<Record<Col, number>> = {};
  const low = header.map((h) => h.replace(/\s+/g, ' ').trim().toLowerCase());
  low.forEach((x, i) => { for (const [c, re] of COLS) if (cols[c] === undefined && re.test(x)) cols[c] = i; });
  if (cols.contract === undefined) { const i = low.findIndex((x) => /^(nr umowy|(numer|nr) projektu)/.test(x)); if (i >= 0) cols.contract = i; }
  return cols.beneficiary !== undefined && cols.contract !== undefined && cols.title !== undefined ? cols : null;
}

const VOIVODESHIPS = ['dolnośląskie', 'kujawsko-pomorskie', 'lubelskie', 'lubuskie', 'łódzkie', 'małopolskie', 'mazowieckie', 'opolskie',
  'podkarpackie', 'podlaskie', 'pomorskie', 'śląskie', 'świętokrzyskie', 'warmińsko-mazurskie', 'wielkopolskie', 'zachodniopomorskie'];

/** "WOJ.: LUBELSKIE, POW.: …, GM.: … | WOJ.: PODLASKIE, …" -> ['lubelskie', 'podlaskie'] */
export function voivodeshipsOf(location: string): string[] {
  const out = new Set<string>();
  for (const m of location.matchAll(/WOJ\.:\s*([^,|]+)/gi)) out.add(m[1]!.trim().toLowerCase());
  if (!out.size) {
    const low = location.toLowerCase();
    for (const v of VOIVODESHIPS) if (new RegExp(`(^|[^\\p{L}-])${v}($|[^\\p{L}-])`, 'u').test(low)) out.add(v);
  }
  if (!out.size && /cały kraj|caly kraj|polska/i.test(location)) out.add('cały kraj');
  return [...out];
}

const iso = (s: string | undefined) => (s ? cellDate(s) : null);
const txt = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim() || null;

/** Wiersz listy projektów -> projekt spółki z bazy albo null (brak jednoznacznego dopasowania). */
export function matchProject(row: string[], cols: Partial<Record<Col, number>>, index: NameIndex, period: string): GrantProject | null {
  const at = (c: Col) => (cols[c] === undefined ? undefined : row[cols[c]!]);
  const beneficiary = at('beneficiary');
  const contractNo = txt(at('contract'));
  if (!beneficiary || !contractNo) return null;
  const entityId = index.get(beneficiary);
  if (!entityId) return null;
  return {
    contractNo, entityId, title: txt(at('title')) ?? contractNo,
    program: txt(at('program')), fund: txt(at('fund')), priority: txt(at('priority')), measure: txt(at('measure')),
    totalValue: parsePlAmount(at('total') ?? null), euAmount: parsePlAmount(at('eu') ?? null), euRate: parsePlAmount(at('rate') ?? null),
    voivodeships: voivodeshipsOf(at('location') ?? ''), startsOn: iso(at('start')), endsOn: iso(at('end')), period,
    currency: 'PLN', matchedBy: 'name',
  };
}

/**
 * Projekty 2014–2020 z otwartych danych Kohesio (Komisja Europejska, plik PL-pp14-20-latest.csv, separator „,”).
 * Plik ma NIP beneficjenta (Beneficiary_Local_Identifier), więc spółkę wskazujemy najpierw po NIP, a dopiero
 * bez NIP po nazwie. Kwoty są w euro. Beneficjentów spoza bazy spółek (w tym osób fizycznych) nie zapisujemy.
 */
type KCol = 'id' | 'title' | 'start' | 'end' | 'rate' | 'total' | 'currency' | 'eu' | 'beneficiary' | 'nip' | 'fund' | 'program' | 'nuts2' | 'nuts3' | 'category';
const KCOLS: Record<KCol, string> = {
  id: 'operation_local_identifier', title: 'operation_name_programme_language', start: 'operation_start_date', end: 'operation_end_date',
  rate: 'cofinancing_rate', total: 'total_eligible_expenditure_amount', currency: 'total_eligible_expenditure_currency', eu: 'project_eu_budget',
  beneficiary: 'beneficiary_name', nip: 'beneficiary_local_identifier', fund: 'fund_name', program: 'programme_name',
  nuts2: 'nuts2_code', nuts3: 'nuts3_code', category: 'category_label',
};

export function kohesioColumns(header: string[]): Partial<Record<KCol, number>> | null {
  const low = header.map((h) => h.replace(/^\uFEFF/, '').trim().toLowerCase());
  const cols: Partial<Record<KCol, number>> = {};
  for (const [k, name] of Object.entries(KCOLS) as [KCol, string][]) { const i = low.indexOf(name); if (i >= 0) cols[k] = i; }
  return cols.id !== undefined && cols.beneficiary !== undefined && cols.title !== undefined ? cols : null;
}

/** Regiony NUTS 2 (wersje 2016 i 2021) -> województwo. */
const NUTS2: Record<string, string> = {
  PL21: 'małopolskie', PL22: 'śląskie', PL41: 'wielkopolskie', PL42: 'zachodniopomorskie', PL43: 'lubuskie', PL51: 'dolnośląskie',
  PL52: 'opolskie', PL61: 'kujawsko-pomorskie', PL62: 'warmińsko-mazurskie', PL63: 'pomorskie', PL71: 'łódzkie', PL72: 'świętokrzyskie',
  PL81: 'lubelskie', PL82: 'podkarpackie', PL84: 'podlaskie', PL91: 'mazowieckie', PL92: 'mazowieckie', PL12: 'mazowieckie',
};

/** Liczba w zapisie z kropką dziesiętną (Kohesio). */
const num = (v: string | undefined) => { const t = (v ?? '').trim(); const n = Number(t); return t !== '' && Number.isFinite(n) ? n : null; };

/** NIP jako 10 cyfr (bez kresek, prefiksu PL); inny identyfikator -> null. */
export function nipOf(raw: string | undefined): string | null {
  const d = (raw ?? '').replace(/^PL/i, '').replace(/[\s-]/g, '');
  return /^\d{10}$/.test(d) ? d : null;
}

export function matchKohesio(row: string[], cols: Partial<Record<KCol, number>>, byName: NameIndex, byNip: Map<string, string | null>): GrantProject | null {
  const at = (c: KCol) => (cols[c] === undefined ? undefined : row[cols[c]!]);
  const contractNo = txt(at('id'));
  const beneficiary = at('beneficiary');
  if (!contractNo || !beneficiary) return null;
  const nip = nipOf(at('nip'));
  let entityId = nip ? byNip.get(nip) ?? null : null;
  let matchedBy: GrantProject['matchedBy'] = 'nip';
  if (!entityId) { entityId = byName.get(beneficiary); matchedBy = 'name'; }
  if (!entityId) return null;
  const voivodeships = [...new Set(`${at('nuts2') ?? ''} ${at('nuts3') ?? ''}`.split(/[^A-Z0-9]+/).map((c) => NUTS2[c.slice(0, 4)]).filter((v): v is string => !!v))];
  const cur = (txt(at('currency')) ?? 'EUR').toUpperCase();
  return {
    contractNo, entityId, title: txt(at('title')) ?? contractNo, program: txt(at('program')), fund: txt(at('fund')), priority: null,
    measure: txt(at('category')), totalValue: num(at('total')), euAmount: num(at('eu')), euRate: num(at('rate')), voivodeships, startsOn: iso(at('start')), endsOn: iso(at('end')), period: '2014-2020',
    currency: cur === 'PLN' ? 'PLN' : 'EUR', matchedBy,
  };
}
