/**
 * Lista ostrzeżeń publicznych KNF (jedna strona HTML z tabelami, po jednej na ustawę).
 * Zapisujemy tylko wpisy z numerem KRS: numer, rodzaj sprawy, kto ją zaczął i rodzaj orzeczenia.
 * Nazw, osób i treści wpisów nie zapisujemy; pełny opis jest u źródła.
 */
export const KNF_URL = 'https://www.knf.gov.pl/dla_konsumenta/ostrzezenia_publiczne';

/** Rodzaj sprawy po nazwie ustawy z nagłówka tabeli. Kolejność ma znaczenie (pośrednictwo przed ubezpieczeniami). */
const KINDS: [string, RegExp][] = [
  ['bank', /prawo bankowe/i],
  ['agent', /obrocie instrumentami.*agent/i],
  ['instruments', /obrocie instrumentami/i],
  ['offer', /ofercie publicznej/i],
  ['commodity', /giełdach towarowych/i],
  ['insurance_sale', /pośrednictwie ubezpieczeniowym|dystrybucji ubezpieczeń/i],
  ['insurance', /działalności ubezpieczeniowej/i],
  ['funds', /funduszach inwestycyjnych/i],
  ['payment', /usługach płatniczych/i],
  ['consumer_credit', /kredycie konsumenckim/i],
  ['mortgage', /kredycie hipotecznym/i],
  ['crowdfunding', /finansowaniu społecznościowym/i],
];

export type KnfOutcome = 'convicted' | 'conditional' | 'dismissed' | 'other';
export interface KnfWarning { krs: string; kind: string; startedBy: 'knf' | 'other' | null; outcome: KnfOutcome | null; firms: number }

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', quot: '"', lt: '<', gt: '>', ndash: '–', mdash: '—', oacute: 'ó', Oacute: 'Ó', sect: '§' };
const text = (html: string) => html
  .replace(/<[^>]+>/g, ' ')
  .replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (m, d?: string, h?: string, n?: string) => (d ? String.fromCodePoint(Number(d)) : h ? String.fromCodePoint(parseInt(h, 16)) : ENTITIES[n!] ?? m))
  .replace(/\s+/g, ' ').trim();

/** Rodzaj orzeczenia; gdy opis wymienia kilka różnych albo zmianę orzeczenia, tylko „other” (czytelnik sprawdza u źródła). */
export function knfOutcome(cell: string): KnfOutcome | null {
  if (!/\p{L}/u.test(cell)) return null;
  if (/uniewinn|uchyl|zmieni/i.test(cell)) return 'other';
  const rest = cell.replace(/warunkowo\s+um(orz|arza)\p{L}*|warunkow\p{L}+\s+umorzeni\p{L}*/giu, '\u0001');
  const hits: KnfOutcome[] = [];
  if (rest.includes('\u0001')) hits.push('conditional');
  if (/skazuj/i.test(rest)) hits.push('convicted');
  if (/umorz|umarza/i.test(rest)) hits.push('dismissed');
  return hits.length === 1 ? hits[0]! : 'other';
}

export function parseKnfWarnings(html: string): { sections: number; entries: number; rows: KnfWarning[] } {
  const src = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
  const rows = new Map<string, KnfWarning>();
  let sections = 0, entries = 0, from = 0;
  for (const m of src.matchAll(/<table[\s\S]*?<\/table>/gi)) {
    const before = text(src.slice(from, m.index));
    from = m.index + m[0].length;
    const title = before.slice(Math.max(0, before.lastIndexOf('Zawiadomienia o podejrzeniu')));
    if (!title.startsWith('Zawiadomienia o podejrzeniu')) continue;
    const kind = KINDS.find(([, re]) => re.test(title))?.[0] ?? 'other';
    sections++;
    for (const tr of m[0].match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
      const c = (tr.match(/<td[\s\S]*?<\/td>/gi) ?? []).map(text);
      if (c.length !== 6 || c[0]!.startsWith('Lp')) continue;
      entries++;
      // tylko pełne, 10-cyfrowe numery; literówek w liście KNF nie poprawiamy, żeby nie wskazać innej spółki
      const krs = [...new Set(c[2]!.match(/(?<!\d)0\d{9}(?!\d)/g) ?? [])];
      if (!krs.length || /podszy/i.test(`${c[1]} ${c[5]}`)) continue;
      const startedBy = /przystąpił/i.test(c[5]!) ? 'other' as const : /zawiadomieni\p{L}*[^.]*UKNF|UKNF złożył/iu.test(c[5]!) ? 'knf' as const : null;
      for (const k of krs) {
        const w: KnfWarning = { krs: k, kind, startedBy, outcome: knfOutcome(c[4]!), firms: krs.length };
        rows.set(JSON.stringify(w), w);
      }
    }
  }
  return { sections, entries, rows: [...rows.values()] };
}
