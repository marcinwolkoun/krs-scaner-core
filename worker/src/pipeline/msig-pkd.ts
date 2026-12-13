/**
 * Indeks branżowy z archiwum MSiG: w ogłoszeniach wpisów KRS (dział XV) rubryka
 * "Dz. 3. Rub. 1. Przedmiot działalności" podaje kody PKD w postaci "56 10 A NAZWA".
 * Archiwum obejmuje wpisy pierwsze i zmiany od 2001 r. do listopada 2025 r., więc pozwala
 * znaleźć spółki danej branży bez wyszukiwarki KRS (której nie automatyzujemy).
 * Wynik to kandydaci do kolejki: aktualną branżę i tak rozstrzyga odpis z API KRS.
 */
import { krsSection } from '../persons/msig.js';

export interface PkdHit { krs: string; codes: string[] }

const PKD_RE = /\b(\d{2}) (\d{2}) ([A-Z])\b/g;

/** Spółki, których wpis w numerze MSiG wymienia kod PKD z podanych działów (np. ['56']). */
export function msigPkdHits(raw: string, divisions: string[]): PkdHit[] {
  const sec = krsSection(raw);
  if (!sec) return [];
  const text = sec.replaceAll('­', '');
  const starts = [...text.matchAll(/(?:^|\s)Poz\.\s(\d+)\.\s?/g)];
  const hits = new Map<string, Set<string>>();
  for (let i = 0; i < starts.length; i++) {
    const s = starts[i]!;
    const entry = text.slice(s.index! + s[0].length, starts[i + 1]?.index ?? text.length);
    const krs = entry.match(/KRS\s(\d{10})/)?.[1];
    if (!krs) continue;
    const at = entry.search(/Przedmiot działalności/);
    if (at < 0) continue;
    // do następnej rubryki ("Dz. 3. Rub. 2.", "Rub. 3.", ale nie podrubryki "PRub.") albo końca wpisu
    const rest = entry.slice(at);
    const stop = rest.search(/(?:Dz\.\s\d+\.\s)?(?<!P)Rub\.\s\d+\./);
    const part = stop >= 0 ? rest.slice(0, stop) : rest;
    for (const m of part.matchAll(PKD_RE)) {
      if (!divisions.includes(m[1]!)) continue;
      const set = hits.get(krs) ?? new Set<string>();
      set.add(`${m[1]}.${m[2]}.${m[3]}`);
      hits.set(krs, set);
    }
  }
  return [...hits].map(([krs, codes]) => ({ krs, codes: [...codes].sort() }));
}
