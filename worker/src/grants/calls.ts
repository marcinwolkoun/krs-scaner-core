/**
 * Nabory wniosków o dotacje unijne z miesięcznych zestawień MFiPR (funduszeeuropejskie.gov.pl/aktualne-nabory):
 *   - programy krajowe: arkusze Aktualne/NOWE × konkurencyjne/niekonkurencyjne,
 *   - programy regionalne: arkusz na województwo,
 *   - Interreg (współpraca międzynarodowa).
 * Kolumny rozpoznajemy po nagłówkach (różnią się między plikami i miesiącami), daty bywają liczbą Excela,
 * tekstem rrrr-mm-dd albo opisem („grudzień, termin niepotwierdzony”), a budżet w mln zł albo w złotych.
 */
import { createHash } from 'node:crypto';
import type { Sheet } from './xlsx.js';

export type GrantScope = 'national' | 'regional' | 'interreg';

export interface GrantCall {
  id: string;
  scope: GrantScope;
  voivodeship: string | null;
  program: string | null;
  actionNo: string | null;
  title: string;
  area: string | null;
  mode: string | null;
  startsOn: string | null;
  endsOn: string | null;
  dateNote: string | null;
  institution: string | null;
  budgetPln: number | null;
  url: string | null;
  urlNote: string | null;
  forBusiness: boolean | null;
  target: string | null;
  notes: string | null;
  isNew: boolean;
  sourceFile: string;
  /** 'list' = miesięczne zestawienie naborów, 'schedule' = roczny harmonogram programu */
  origin: 'list' | 'schedule';
}

/** Nazwa arkusza regionalnego -> województwo (małe litery, jak w public.entity.voivodeship po lower()). */
const VOIV: [RegExp, string][] = [
  [/doln/i, 'dolnośląskie'], [/kujaw/i, 'kujawsko-pomorskie'], [/lubel/i, 'lubelskie'], [/lubus/i, 'lubuskie'],
  [/łódz|lodz/i, 'łódzkie'], [/małop|malop/i, 'małopolskie'], [/mazow/i, 'mazowieckie'], [/^opol/i, 'opolskie'],
  [/podkarp/i, 'podkarpackie'], [/podlas/i, 'podlaskie'], [/^pomor/i, 'pomorskie'], [/śląs|slas/i, 'śląskie'],
  [/święt|swiet/i, 'świętokrzyskie'], [/warm/i, 'warmińsko-mazurskie'], [/wielkop/i, 'wielkopolskie'], [/zachodniop/i, 'zachodniopomorskie'],
];
export function voivodeshipOf(sheetName: string): string | null {
  const s = sheetName.trim();
  // „Pomorskie” nie może złapać „Kujawsko-Pomorskie” ani „Zachodniopomorskie”: te sprawdzamy wcześniej
  for (const [re, v] of VOIV) if (re.test(s)) return v;
  return null;
}

export const REGIONAL_PROGRAM: Record<string, string> = {
  'dolnośląskie': 'Fundusze Europejskie dla Dolnego Śląska', 'kujawsko-pomorskie': 'Fundusze Europejskie dla Kujaw i Pomorza',
  'lubelskie': 'Fundusze Europejskie dla Lubelskiego', 'lubuskie': 'Fundusze Europejskie dla Lubuskiego',
  'łódzkie': 'Fundusze Europejskie dla Łódzkiego', 'małopolskie': 'Fundusze Europejskie dla Małopolski',
  'mazowieckie': 'Fundusze Europejskie dla Mazowsza', 'opolskie': 'Fundusze Europejskie dla Opolskiego',
  'podkarpackie': 'Fundusze Europejskie dla Podkarpacia', 'podlaskie': 'Fundusze Europejskie dla Podlaskiego',
  'pomorskie': 'Fundusze Europejskie dla Pomorza', 'śląskie': 'Fundusze Europejskie dla Śląskiego',
  'świętokrzyskie': 'Fundusze Europejskie dla Świętokrzyskiego', 'warmińsko-mazurskie': 'Fundusze Europejskie dla Warmii i Mazur',
  'wielkopolskie': 'Fundusze Europejskie dla Wielkopolski', 'zachodniopomorskie': 'Fundusze Europejskie dla Pomorza Zachodniego',
};

/** Skróty programów krajowych z zestawień -> pełne nazwy. */
export const NATIONAL_PROGRAM: Record<string, string> = {
  FENG: 'Fundusze Europejskie dla Nowoczesnej Gospodarki', FENIKS: 'Fundusze Europejskie na Infrastrukturę, Klimat, Środowisko',
  FERS: 'Fundusze Europejskie dla Rozwoju Społecznego', FERC: 'Fundusze Europejskie na Rozwój Cyfrowy',
  FEPW: 'Fundusze Europejskie dla Polski Wschodniej', PTFE: 'Pomoc Techniczna dla Funduszy Europejskich',
  FER: 'Fundusze Europejskie dla Rybactwa', FEPZ: 'Fundusze Europejskie dla Pomorza Zachodniego',
};

type Field = 'actionNo' | 'title' | 'program' | 'mode' | 'start' | 'end' | 'area' | 'institution' | 'budget' | 'url' | 'target' | 'forBusiness' | 'isNew' | 'notes';
const HEADERS: [Field, RegExp][] = [
  ['actionNo', /^nr\b/], ['title', /^nazwa (działania|priorytetu)/], ['program', /^program$/], ['mode', /^tryb/],
  ['start', /data rozpocz/], ['end', /data zako/], ['area', /^obszar/], ['institution', /^instytucja/],
  ['url', /^link/], ['target', /grupa docelowa|dla kogo/], ['forBusiness', /dla przedsiębiorców/], ['isNew', /nowy\?/], ['notes', /^uwagi/],
];

const clean = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const norm = (s: string) => clean(s).toLowerCase();

/** Kolumny arkusza: indeks wiersza nagłówka i mapa pole -> kolumna. Budżet: kolumna w złotych, nie w euro. */
function headerMap(rows: string[][]): { at: number; cols: Partial<Record<Field, number>> } | null {
  for (let i = 0; i < Math.min(rows.length, 6); i++) {
    const h = (rows[i] ?? []).map(norm);
    if (!h.some((x) => /data rozpocz/.test(x))) continue;
    const cols: Partial<Record<Field, number>> = {};
    h.forEach((x, j) => {
      for (const [f, re] of HEADERS) if (cols[f] === undefined && re.test(x)) cols[f] = j;
      if (/^budżet/.test(x) && !/euro/.test(x)) cols.budget ??= j;
    });
    return { at: i, cols };
  }
  return null;
}

/** Data Excela (dni od 1899-12-30), rrrr-mm-dd, dd.mm.rrrr albo dd/mm/rrrr -> ISO; inaczej null. */
export function cellDate(v: string): string | null {
  const t = clean(v);
  if (/^\d{5}(\.\d+)?$/.test(t)) {
    const d = new Date(Math.round((Number(t) - 25569) * 864e5));
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  }
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})/.exec(t);
  if (m) return `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  return null;
}

/** Budżet z kolumny „w mln zł”; wartości > 100 000 to już złote (część województw wpisuje pełną kwotę). */
export function budgetPln(v: string): number | null {
  const t = clean(v).replace(/\s/g, '').replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  if (!(n > 0)) return null;
  return Math.round(n > 100_000 ? n : n * 1_000_000);
}

const yesNo = (v: string): boolean | null => { const t = norm(v); return /^tak/.test(t) ? true : /^nie/.test(t) ? false : null; };

function callId(c: Omit<GrantCall, 'id' | 'sourceFile' | 'isNew' | 'origin'>): string {
  const key = [c.scope, c.voivodeship, c.program, c.actionNo, c.title, c.area, c.startsOn ?? c.dateNote, c.endsOn, c.institution, c.url].map((x) => norm(x ?? '')).join('|');
  return createHash('sha1').update(key).digest('hex').slice(0, 20);
}

export function parseCalls(sheets: Sheet[], scope: GrantScope, sourceFile: string): GrantCall[] {
  const byId = new Map<string, GrantCall>();
  for (const sheet of sheets) {
    const hm = headerMap(sheet.rows);
    if (!hm) continue;
    const voiv = scope === 'regional' ? voivodeshipOf(sheet.name) : null;
    if (scope === 'regional' && !voiv) continue;
    const sheetNew = /nowe/i.test(sheet.name);
    const sheetMode = /niekonk/i.test(sheet.name) ? 'niekonkurencyjny' : /konk/i.test(sheet.name) ? 'konkurencyjny' : null;
    const get = (row: string[], f: Field) => (hm.cols[f] === undefined ? '' : clean(row[hm.cols[f]!]));
    for (const row of sheet.rows.slice(hm.at + 1)) {
      const title = get(row, 'title');
      const institution = get(row, 'institution');
      if (!title || /^suma$/i.test(institution)) continue;
      const startRaw = get(row, 'start'), endRaw = get(row, 'end');
      const startsOn = cellDate(startRaw), endsOn = cellDate(endRaw);
      const dateNote = (!startsOn && startRaw) || (!endsOn && endRaw) ? clean([startsOn ? '' : startRaw, endsOn ? '' : endRaw].filter(Boolean).join(' – ')) : null;
      const linkRaw = get(row, 'url');
      const url = /^https?:\/\/\S+$/i.test(linkRaw.split(/\s/)[0] ?? '') ? linkRaw.split(/\s/)[0]! : (/(https?:\/\/\S+)/.exec(linkRaw)?.[1] ?? null);
      const plannedOn = !url ? cellDate(linkRaw) : null;
      const urlNote = url ? null : plannedOn ? `planowane ogłoszenie ${plannedOn}` : (linkRaw || null);
      let modeRaw = norm(get(row, 'mode'));
      if (scope === 'interreg') modeRaw = modeRaw === 'tak' ? 'konkurencyjny' : modeRaw === 'nie' ? 'niekonkurencyjny' : '';
      const mode = /niekon/.test(modeRaw) ? 'niekonkurencyjny' : /kon/.test(modeRaw) ? 'konkurencyjny' : sheetMode;
      const programRaw = get(row, 'program');
      const program = scope === 'regional' ? REGIONAL_PROGRAM[voiv!]! : (NATIONAL_PROGRAM[programRaw.toUpperCase()] ?? (programRaw || null));
      const base = {
        scope, voivodeship: voiv, program, actionNo: get(row, 'actionNo').replace(/^działanie\s*/i, '') || null, title,
        area: get(row, 'area') || null, mode, startsOn, endsOn, dateNote, institution: institution || null,
        budgetPln: budgetPln(get(row, 'budget')), url, urlNote, forBusiness: yesNo(get(row, 'forBusiness')),
        target: get(row, 'target') || null, notes: get(row, 'notes') || null,
      };
      const id = callId(base);
      const prev = byId.get(id);
      const isNew = sheetNew || yesNo(get(row, 'isNew')) === true;
      if (prev) { prev.isNew ||= isNew; continue; }
      byId.set(id, { ...base, id, isNew, sourceFile, origin: 'list' });
    }
  }
  return [...byId.values()];
}
