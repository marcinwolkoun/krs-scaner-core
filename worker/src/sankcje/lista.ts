/**
 * Polska lista sankcyjna (ustawa z 13.04.2022, prowadzi ją MSWiA): jedna strona HTML z tabelą osób i tabelą podmiotów.
 * Bierzemy tylko obecnie wpisane polskie spółki: numer i datę wpisu. Tabeli osób, nazw i uzasadnień nie zapisujemy.
 */
export const SANCTIONS_URL = 'https://www.gov.pl/web/mswia/lista-osob-i-podmiotow-objetych-sankcjami';

/** Dokładnie jeden z numerów jest podany: KRS, a gdy lista nie ma pełnego numeru KRS, to NIP spółki. */
export interface SanctionedCompany { krs: string | null; nip: string | null; listedOn: string }
export interface SanctionsList { entries: number; removed: number; updatedOn: string | null; rows: SanctionedCompany[] }

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', quot: '"', lt: '<', gt: '>', ndash: '–', mdash: '—', oacute: 'ó', Oacute: 'Ó' };
const text = (html: string) => html
  .replace(/<[^>]+>/g, ' ')
  .replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (m, d?: string, h?: string, n?: string) => (d ? String.fromCodePoint(Number(d)) : h ? String.fromCodePoint(parseInt(h, 16)) : ENTITIES[n!] ?? m))
  .replace(/\s+/g, ' ').trim();
const isoDate = (s: string) => { const m = /(\d{2})\.(\d{2})\.(\d{4})/.exec(s); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };

function validNip(nip: string): boolean {
  const sum = [6, 5, 7, 2, 3, 4, 5, 6, 7].reduce((s, w, i) => s + w * Number(nip[i]), 0) % 11;
  return sum === Number(nip[9]);
}
/** NIP zapisujemy tylko przy nazwie z polską formą prawną: lista zawiera też osoby prowadzące działalność i firmy zagraniczne. */
const POLISH_FORM = /sp\.?\s*z\s*o\.?\s*o|spółk\p{L}+\s+(z\s+ograniczoną|akcyjn|komandytow|jawn)|(?<!\p{L})S\.\s?A\./iu;

export function parseSanctions(html: string): SanctionsList {
  const rows = new Map<string, SanctionedCompany>();
  let entries = 0, removed = 0, updatedOn: string | null = null;
  for (const [table] of html.matchAll(/<table[\s\S]*?<\/table>/gi)) {
    const trs = (table.match(/<tr[\s\S]*?<\/tr>/gi) ?? []).map((tr) => (tr.match(/<t[dh][\s\S]*?<\/t[dh]>/gi) ?? []).map(text));
    const head = (trs[0] ?? []).join(' ');
    // historia strony: pierwszy wiersz to ostatnia zmiana
    if (/Wersja/.test(head) && /zmiany/.test(head)) updatedOn = isoDate(trs[1]?.[2] ?? '');
    if (!/Nazwa podmiotu/i.test(head)) continue;
    for (const c of trs.slice(1)) {
      if (c.length !== 6) continue;
      const listedOn = isoDate(c[4]!);
      if (!listedOn) continue;
      entries++;
      if (/\d/.test(c[5]!)) { removed++; continue; }
      // tylko pełne, 10-cyfrowe numery; niepełnych nie uzupełniamy, żeby nie wskazać innej spółki
      const krs = /KRS\D{0,12}(0\d{9})(?!\d)/i.exec(c[1]!)?.[1] ?? null;
      const nip = krs ? null : /NIP\D{0,12}(\d{10})(?!\d)/i.exec(c[1]!)?.[1] ?? null;
      if (!krs && !(nip && validNip(nip) && POLISH_FORM.test(c[0]!))) continue;
      rows.set(krs ?? nip!, { krs, nip, listedOn });
    }
  }
  return { entries, removed, updatedOn, rows: [...rows.values()] };
}
