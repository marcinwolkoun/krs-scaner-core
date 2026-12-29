/**
 * Harmonogramy naborów (plany na 12 miesięcy) z funduszeeuropejskie.gov.pl/nabory-wnioskow/harmonogramy-naborow-fe/.
 * Każdy program publikuje własny plik: większość w XLSX według wzoru MFiPR (dwa układy: krajowy „Priorytet / Działanie /
 * Data początkowa…” i regionalny „Program / Działanie - kod i nazwa / Przewidywana data rozpoczęcia…”), część tylko w PDF
 * (te pokazujemy jako link). Wiersze harmonogramu trafiają do etl.grant_call z origin = 'schedule', o ile tego samego
 * naboru nie ma już w miesięcznym zestawieniu.
 */
import { createHash } from 'node:crypto';
import { parsePlAmount } from '../lib/pl.js';
import { cellDate, NATIONAL_PROGRAM, REGIONAL_PROGRAM, type GrantCall } from './calls.js';
import type { Sheet } from './xlsx.js';

export const SCHEDULES_PAGE = '/nabory-wnioskow/harmonogramy-naborow-fe/';

export interface ScheduleFile { title: string; url: string }
export interface ScheduleTarget { scope: 'national' | 'regional'; voivodeship: string | null; program: string; label: string }

const clean = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const norm = (s: string) => clean(s).toLowerCase();
const decode = (s: string) => s.replace(/&#8211;/g, '–').replace(/&#8222;|&#8221;|&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#039;|&#8217;/g, "'");

/** Pozycje listy harmonogramów z jednej strony HTML (li.document-list-item: tytuł w h3, plik w data-url). */
export function parseScheduleList(html: string): ScheduleFile[] {
  const out: ScheduleFile[] = [];
  for (const block of html.split(/<li[^>]*document-list-item[^>]*>/).slice(1)) {
    const title = /<h3[^>]*>([\s\S]*?)<\/h3>/.exec(block)?.[1];
    const url = /data-url="([^"]+)"/.exec(block)?.[1];
    if (title && url) out.push({ title: clean(decode(title.replace(/<[^>]+>/g, ''))), url });
  }
  return out;
}

const NATIONAL_FULL: [RegExp, string][] = [
  [/nowoczesnej gospodarki/i, NATIONAL_PROGRAM.FENG!], [/infrastruktur/i, NATIONAL_PROGRAM.FENIKS!],
  [/rozwoju społecznego/i, NATIONAL_PROGRAM.FERS!], [/rozwój cyfrowy/i, NATIONAL_PROGRAM.FERC!],
  [/polski wschodniej/i, NATIONAL_PROGRAM.FEPW!], [/pomoc techniczna/i, NATIONAL_PROGRAM.PTFE!],
  [/rybactw|rybac|grupa działania|grupy działania|lokalna grupa|partnerstwo dla/i, NATIONAL_PROGRAM.FER!],
];

/** Tytuł pozycji -> program i obszar. Programy regionalne od najdłuższej nazwy („Pomorza Zachodniego” przed „Pomorza”). */
export function scheduleTarget(title: string): ScheduleTarget | null {
  const t = clean(title);
  const regional = Object.entries(REGIONAL_PROGRAM).sort((a, b) => b[1].length - a[1].length);
  for (const [voiv, program] of regional) {
    if (t.toLowerCase().includes(program.toLowerCase())) return { scope: 'regional', voivodeship: voiv, program, label: program };
  }
  for (const [re, program] of NATIONAL_FULL) {
    if (!re.test(t)) continue;
    // lokalne grupy rybackie: nazwa grupy po myślniku („Harmonogram naborów wniosków - 10. Rybacka Lokalna Grupa…”)
    const lgd = /\s[-–]\s*(?:\d+\.\s*)?(.+)$/.exec(t)?.[1];
    const label = program === NATIONAL_PROGRAM.FER && lgd && !/fundusze europejskie/i.test(lgd) ? lgd : program;
    return { scope: 'national', voivodeship: null, program, label };
  }
  return null;
}

type Field = 'priority' | 'action' | 'title' | 'types' | 'applicants' | 'start' | 'end' | 'budget' | 'area' | 'institution' | 'mode' | 'notes' | 'sme';
const HEADERS: [Field, RegExp][] = [
  ['priority', /^priorytet$/], ['action', /^działanie/], ['title', /^tytuł naboru/], ['types', /^typy projektów/],
  ['applicants', /^wnioskodawcy/], ['budget', /^(kwota dofinansowania|całkowity budżet)/], ['area', /^obszar/],
  ['institution', /^instytucja/], ['mode', /^sposób wyboru/], ['notes', /^informacje dodatkowe/], ['sme', /^dotyczy mśp/],
];
const isStart = (h: string) => /data początkowa|data rozpocz/.test(h);
const isEnd = (h: string) => /data końcowa|data zakończ/.test(h);

function headerMap(rows: string[][]): { at: number; cols: Partial<Record<Field, number>> } | null {
  for (let i = 0; i < Math.min(rows.length, 12); i++) {
    const h = (rows[i] ?? []).map(norm);
    if (!h.some(isStart) || !h.some(isEnd)) continue;
    const cols: Partial<Record<Field, number>> = {};
    h.forEach((x, j) => {
      for (const [f, re] of HEADERS) if (cols[f] === undefined && re.test(x)) cols[f] = j;
      // wzór regionalny ma dwie kolumny „Przewidywana data rozpoczęcia” (rok/miesiąc/dzień i pełna data) – bierzemy ostatnią
      if (isStart(x)) cols.start = j;
      if (isEnd(x) && cols.end === undefined) cols.end = j;
    });
    return { at: i, cols };
  }
  return null;
}

/** "FELU.03.09 Ochrona…", "Działanie 1.1 Ścieżka SMART", "01.04 Rozwój…" -> "3.9", "1.1", "1.4" */
export function actionNumber(raw: string): string | null {
  const m = /(?:^|[\s.])(\d{1,2})\.(\d{1,2})(?!\d)/.exec(clean(raw).replace(/^[A-Z]{2,6}(?=\.)/, ''));
  return m ? `${Number(m[1])}.${Number(m[2])}` : null;
}
const actionName = (raw: string) => clean(raw).replace(/^(działanie\s+)?([A-Z]{2,6}\.)?\d{1,2}\.\d{1,2}(\.\d+)?\s*/i, '') || null;

const MONTHS = ['styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec', 'lipiec', 'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień'];

/** Data z harmonogramu: pełna data albo sam miesiąc „2027-03” (wtedy pierwszy dzień i opis miesiąca). */
function scheduleDate(v: string): { on: string | null; note: string | null } {
  const on = cellDate(v);
  if (on) return { on, note: null };
  const m = /^(\d{4})-(\d{2})$/.exec(clean(v));
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) return { on: `${m[1]}-${m[2]}-01`, note: `${MONTHS[Number(m[2]) - 1]} ${m[1]}` };
  return { on: null, note: clean(v) || null };
}

const skipRow = (title: string) => /^\d+$|^pole |^\(|^rok$|^nie dotyczy$/i.test(title);

export function parseSchedule(sheets: Sheet[], target: ScheduleTarget, sourceFile: string, today = new Date()): GrantCall[] {
  const oldest = new Date(today.getTime() - 30 * 864e5).toISOString().slice(0, 10);
  const byId = new Map<string, GrantCall>();
  for (const sheet of sheets) {
    if (/wskazówki|słownik|listy rozwijane/i.test(sheet.name)) continue;
    const hm = headerMap(sheet.rows);
    if (!hm) continue;
    const get = (row: string[], f: Field) => (hm.cols[f] === undefined ? '' : clean(row[hm.cols[f]!]));
    for (const row of sheet.rows.slice(hm.at + 1)) {
      const actionRaw = get(row, 'action');
      const titleRaw = get(row, 'title');
      let title = (titleRaw && !/^w działaniu będzie|^-$/i.test(titleRaw) ? titleRaw : null) ?? actionName(actionRaw) ?? get(row, 'types');
      // „FENX.09.01 Odbudowa…” -> „Odbudowa…”; „Nabór dla konsorcjów.” -> „Ścieżka SMART – nabór dla konsorcjów”
      title = title.replace(/^[A-Z]{2,6}\.\d{1,2}\.\d{1,2}(\.\d+)?\s+/, '').replace(/\.$/, '');
      if (/^nabór dla /i.test(title) && actionName(actionRaw)) title = `${actionName(actionRaw)} – ${title[0]!.toLowerCase()}${title.slice(1)}`;
      if (!title || skipRow(title) || skipRow(actionRaw)) continue;
      const s = scheduleDate(get(row, 'start')), e = scheduleDate(get(row, 'end'));
      if (!s.on && !e.on) continue;
      if ((e.on && e.on < oldest) || (!e.on && s.on && s.on < oldest)) continue; // nabór już zamknięty
      const modeRaw = norm(get(row, 'mode'));
      const applicants = get(row, 'applicants');
      const sme = norm(get(row, 'sme'));
      const forBusiness = /^tak/.test(sme) ? true : /przedsiębior|mśp|msp/i.test(applicants) ? true : /^nie/.test(sme) ? false : null;
      const dateNote = [s.on ? (s.note ? `start: ${s.note}` : '') : s.note, e.on ? '' : e.note].filter(Boolean).join(' – ') || null;
      const budget = parsePlAmount(get(row, 'budget').replace(/\s/g, ''));
      const base = {
        scope: target.scope, voivodeship: target.voivodeship, program: target.program, actionNo: actionNumber(actionRaw),
        title, area: actionName(actionRaw) && titleRaw ? actionName(actionRaw) : null,
        mode: /niekon/.test(modeRaw) ? 'niekonkurencyjny' : /kon/.test(modeRaw) ? 'konkurencyjny' : null,
        startsOn: s.on, endsOn: e.on, dateNote, institution: get(row, 'institution') || null,
        budgetPln: budget && budget > 1000 ? Math.round(budget) : null, url: null, urlNote: 'z harmonogramu naborów',
        forBusiness, target: applicants || null, notes: get(row, 'notes') || null,
      };
      const key = ['schedule', base.scope, base.voivodeship, base.program, base.actionNo, base.title, base.startsOn ?? base.dateNote, base.endsOn].map((x) => norm(x ?? '')).join('|');
      const id = createHash('sha1').update(key).digest('hex').slice(0, 20);
      if (!byId.has(id)) byId.set(id, { ...base, id, isNew: false, sourceFile, origin: 'schedule' });
    }
  }
  return [...byId.values()];
}

/** Ten sam nabór w miesięcznym zestawieniu: ten sam obszar i program, działanie i data startu albo obie daty. */
export function dropKnown(schedule: GrantCall[], lists: GrantCall[]): GrantCall[] {
  const area = (c: GrantCall) => `${c.scope}|${c.voivodeship ?? ''}|${c.scope === 'regional' ? '' : norm(c.program ?? '')}`;
  const keys = new Set<string>();
  for (const c of lists) {
    if (c.actionNo && c.startsOn) keys.add(`${area(c)}|a|${c.actionNo}|${c.startsOn}`);
    if (c.startsOn && c.endsOn) keys.add(`${area(c)}|d|${c.startsOn}|${c.endsOn}`);
  }
  return schedule.filter((c) => !(c.actionNo && c.startsOn && keys.has(`${area(c)}|a|${c.actionNo}|${c.startsOn}`))
    && !(c.startsOn && c.endsOn && keys.has(`${area(c)}|d|${c.startsOn}|${c.endsOn}`)));
}
