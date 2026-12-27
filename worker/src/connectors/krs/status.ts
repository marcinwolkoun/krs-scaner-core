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
function ongoing(stages: Stage[]): boolean {
  const looseEnds = stages.filter((s) => s.end && !s.start);
  return stages.some((s) => s.start && !s.end && !looseEnds.some((e) => !s.startDate || !e.endDate || e.endDate >= s.startDate));
}

const field = (o: J, re: RegExp): unknown => o[Object.keys(o).find((k) => re.test(k)) ?? ''];

/** null = w dziale 6 nie ma trwającego postępowania. */
export function proceedingStatus(d6: unknown): Extract<EntityStatus, 'in_bankruptcy' | 'in_liquidation' | 'in_restructuring'> | null {
  if (!isObj(d6)) return null;
  const bankruptcy = items(d6.postepowanieUpadlosciowe).map((p): Stage => ({
    start: filled(p.informacjaOOgloszeniuUpadlosci).length > 0, startDate: dateIn(p.informacjaOOgloszeniuUpadlosci, 'data'),
    end: filled(p.opisZakonczeniaProcesuUpadlosci).length > 0, endDate: dateIn(p.opisZakonczeniaProcesuUpadlosci, 'dataZakonczeniaPostepowania'),
  }));
  if (ongoing(bankruptcy)) return 'in_bankruptcy';

  const liquidation = items(d6.likwidacja).map((p): Stage => ({
    start: filled(p.otwarcieLikwidacji).length > 0, startDate: null, end: filled(p.zakonczenieLikwidacji).length > 0, endDate: null,
  }));
  if (ongoing(liquidation)) return 'in_liquidation';

  const restructuring = Object.entries(d6).filter(([k]) => /^postepowanie(Restrukturyzacyjne|Ukladowe$)/.test(k)).flatMap(([k, v]) => items(v).map((p): Stage & { old: boolean } => {
    const open = field(p, /^otwarciePostepowania/), close = field(p, /^zakonczeniePostepowania/);
    return { start: filled(open).length > 0, startDate: dateIn(open, 'dataNadaniaKlauzuliWykonalnosci'), end: filled(close).length > 0, endDate: dateIn(close, 'data'),
      // przed 2016 r. „postępowanie układowe” to inna, dawna ustawa; takie wpisy bywają bez zakończenia
      old: k === 'postepowanieUkladowe' && !((dateIn(open, 'dataNadaniaKlauzuliWykonalnosci') ?? '') >= '2016') };
  })).filter((s) => !s.old);
  // sąd zwykle nie dopisuje końca restrukturyzacji, po której ogłoszono upadłość
  const lastBankruptcy = bankruptcy.map((s) => s.startDate ?? '').sort().at(-1) ?? '';
  return ongoing(restructuring.filter((s) => !s.startDate || s.startDate > lastBankruptcy)) ? 'in_restructuring' : null;
}
