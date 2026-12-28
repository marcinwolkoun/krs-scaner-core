/**
 * Stan podmiotu z działu 6 odpisu KRS: trwająca upadłość, likwidacja albo restrukturyzacja.
 * Sąd zostawia w dziale 6 także postępowania zakończone (z datą albo opisem zakończenia), więc sam wpis
 * nie znaczy, że spółka jest dziś w upadłości lub likwidacji. Działa dla odpisu aktualnego i pełnego:
 * w pełnym każde pole to lista wersji, a wersja z nrWpisuWykr jest już wykreślona.
 */
import { toIsoDate } from '../../lib/pl.js';
import type { EntityStatus } from '../core/canonical.js';

type J = Record<string, unknown>;
const isObj = (v: unknown): v is J => !!v && typeof v === 'object' && !Array.isArray(v);
const items = (v: unknown): J[] => (Array.isArray(v) ? v.filter(isObj) : isObj(v) ? [v] : []);

/** Obowiązująca wartość pola: obiekt z odpisu aktualnego albo ostatnia niewykreślona wersja z pełnego. */
function current(v: unknown): unknown {
  return Array.isArray(v) ? v.filter((x) => isObj(x) && x.nrWpisuWykr == null).at(-1) : v;
}
/** Wypełnione pola wartości, bez numerów wpisów. */
function filled(v: unknown): string[] {
  const c = current(v);
  if (typeof c === 'string') return c.trim() ? [c.trim()] : [];
  if (!isObj(c)) return [];
  return Object.entries(c).filter(([k, x]) => !k.startsWith('nrWpisu') && typeof x === 'string' && x.trim() !== '').map(([, x]) => (x as string).trim());
}
const dateIn = (v: unknown, key: string): string | null => {
  const c = current(v);
  return isObj(c) && typeof c[key] === 'string' ? toIsoDate(c[key] as string) : null;
};

interface Stage { start: boolean; startDate: string | null; end: boolean; endDate: string | null }

/** Trwa, gdy jakieś otwarcie nie ma zakończenia: ani we własnym wpisie, ani w osobnym, późniejszym. */
function ongoing(stages: Stage[]): Stage | null {
  const looseEnds = stages.filter((s) => s.end && !s.start);
  return stages.filter((s) => s.start && !s.end && !looseEnds.some((e) => !s.startDate || !e.endDate || e.endDate >= s.startDate))
    .sort((a, b) => (a.startDate ?? '').localeCompare(b.startDate ?? '')).at(-1) ?? null;
}

const field = (o: J, re: RegExp): unknown => o[Object.keys(o).find((k) => re.test(k)) ?? ''];

const MONTHS = ['STYCZNIA', 'LUTEGO', 'MARCA', 'KWIETNIA', 'MAJA', 'CZERWCA', 'LIPCA', 'SIERPNIA', 'WRZEŚNIA', 'PAŹDZIERNIKA', 'LISTOPADA', 'GRUDNIA'];
/** Najpóźniejsza data w opisie („UCHWAŁA … Z DNIA 27 WRZEŚNIA 2023 …, 27.09.2023”); przyszłe i niemożliwe pomijamy. */
export function lastDateIn(text: string, today = new Date().toISOString().slice(0, 10)): string | null {
  const iso = (y: string, m: number, d: string) => `${y}-${String(m).padStart(2, '0')}-${d.padStart(2, '0')}`;
  const found = [
    ...[...text.matchAll(/(?<!\d)(\d{1,2})[.,/-](\d{1,2})[.,/-](\d{4})(?!\d)/g)].map((m) => iso(m[3]!, Number(m[2]), m[1]!)),
    ...[...text.matchAll(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g)].map((m) => iso(m[1]!, Number(m[2]), m[3]!)),
    ...[...text.toUpperCase().matchAll(new RegExp(`(?<!\\d)(\\d{1,2})\\s+(${MONTHS.join('|')})\\s+(\\d{4})`, 'g'))].map((m) => iso(m[3]!, MONTHS.indexOf(m[2]!) + 1, m[1]!)),
  ].filter((d) => d >= '1990' && d <= today && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d));
  return found.sort().at(-1) ?? null;
}

export interface Proceeding { status: Extract<EntityStatus, 'in_bankruptcy' | 'in_liquidation' | 'in_restructuring' | 'suspended'>; /** Data otwarcia (postanowienia albo uchwały), gdy odpis ją podaje. */ since: string | null }

/** null = w dziale 6 nie ma trwającego postępowania. */
export function currentProceeding(d6: unknown): Proceeding | null {
  if (!isObj(d6)) return null;
  const bankruptcy = items(d6.postepowanieUpadlosciowe).map((p): Stage => ({
    start: filled(p.informacjaOOgloszeniuUpadlosci).length > 0, startDate: dateIn(p.informacjaOOgloszeniuUpadlosci, 'data'),
    end: filled(p.opisZakonczeniaProcesuUpadlosci).length > 0, endDate: dateIn(p.opisZakonczeniaProcesuUpadlosci, 'dataZakonczeniaPostepowania'),
  }));
  const b = ongoing(bankruptcy);
  if (b) return { status: 'in_bankruptcy', since: b.startDate };

  const liquidation = items(d6.likwidacja).map((p): Stage => ({
    start: filled(p.otwarcieLikwidacji).length > 0, startDate: lastDateIn(filled(p.otwarcieLikwidacji).join(' ')), end: filled(p.zakonczenieLikwidacji).length > 0, endDate: null,
  }));
  const l = ongoing(liquidation);
  if (l) return { status: 'in_liquidation', since: l.startDate };

  const restructuring = Object.entries(d6).filter(([k]) => /^postepowanie(Restrukturyzacyjne|Ukladowe$)/.test(k)).flatMap(([k, v]) => items(v).map((p): Stage & { old: boolean } => {
    const open = field(p, /^otwarciePostepowania/), close = field(p, /^zakonczeniePostepowania/);
    return { start: filled(open).length > 0, startDate: dateIn(open, 'dataNadaniaKlauzuliWykonalnosci'), end: filled(close).length > 0, endDate: dateIn(close, 'data'),
      // przed 2016 r. „postępowanie układowe” to inna, dawna ustawa; takie wpisy bywają bez zakończenia
      old: k === 'postepowanieUkladowe' && !((dateIn(open, 'dataNadaniaKlauzuliWykonalnosci') ?? '') >= '2016') };
  })).filter((s) => !s.old);
  // sąd zwykle nie dopisuje końca restrukturyzacji, po której ogłoszono upadłość
  const lastBankruptcy = bankruptcy.map((s) => s.startDate ?? '').sort().at(-1) ?? '';
  const r = ongoing(restructuring.filter((s) => !s.startDate || s.startDate > lastBankruptcy));
  if (r) return { status: 'in_restructuring', since: r.startDate };

  // zawieszenie działalności: ostatnie zawieszenie bez daty wznowienia
  const suspension = ongoing(items(d6.zawieszenieWznowienie).map((p): Stage => ({
    start: filled(p.dataZawieszenia).length > 0, startDate: toIsoDate(filled(p.dataZawieszenia)[0] ?? null),
    end: filled(p.dataWznowienia).length > 0, endDate: toIsoDate(filled(p.dataWznowienia)[0] ?? null),
  })));
  return suspension ? { status: 'suspended', since: suspension.startDate } : null;
}
