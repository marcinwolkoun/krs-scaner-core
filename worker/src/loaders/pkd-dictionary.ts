/**
 * Słownik PKD. Pełny słownik PKD 2007 (sekcje, działy, grupy, klasy, podklasy z nazwami
 * urzędowymi) jest w `data/pkd2007.json` i ładuje go `npm run pkd:import`.
 *
 * Odpisy KRS nie mówią, w której wersji PKD podano kody. Od 2025 r. część spółek ma kody
 * PKD 2025 (np. 62.10.B), które wyglądają tak samo jak kody PKD 2007. Rozstrzygamy to na
 * poziomie całej listy spółki: jeśli choć jeden kod podklasy nie istnieje w PKD 2007,
 * cała lista jest w PKD 2025 (`detectPkdVersion`).
 *
 * Brakujące poziomy wyżej tworzymy z nazwą z pełnego słownika (PKD 2007) albo zastępczą
 * ("Dział 62") dla PKD 2025, dopóki nie wgramy słownika PKD 2025.
 */
import { readFileSync } from 'node:fs';
import type { Sql } from './db.js';

export type PkdVersion = '2007' | '2025';
export interface PkdEntry { code: string; level: 'section' | 'division' | 'group' | 'class' | 'subclass'; name: string }

export const PKD2007: PkdEntry[] = JSON.parse(readFileSync(new URL('../../data/pkd2007.json', import.meta.url), 'utf8'));
const PKD2007_BY_CODE = new Map(PKD2007.map((e) => [e.code, e]));
const PKD2007_SUBCLASSES = new Set(PKD2007.filter((e) => e.level === 'subclass').map((e) => e.code));
/** Podklasy PKD 2025 z nazwami (bez wyższych poziomów). */
export const PKD2025_SUBCLASSES: { code: string; name: string }[] = JSON.parse(readFileSync(new URL('../../data/pkd2025-subclasses.json', import.meta.url), 'utf8'));
const PKD2025_BY_CODE = new Map(PKD2025_SUBCLASSES.map((e) => [e.code, e.name]));

/** Wersja PKD dla listy kodów podklas jednej spółki. */
export function detectPkdVersion(codes: string[]): PkdVersion {
  // PKD 2025 tylko wtedy, gdy jest kod spoza PKD 2007, który istnieje w PKD 2025.
  // Kody spoza obu słowników (np. 51.70.A, 45.21.A z PKD 2004) to stare wpisy: lista zostaje przy 2007.
  return codes.some((c) => !PKD2007_SUBCLASSES.has(c) && PKD2025_BY_CODE.has(c)) ? '2025' : '2007';
}

/** Zakresy działów w sekcjach. PKD 2025 (NACE Rev. 2.1) ma inne litery sekcji od G w górę. */
const SECTIONS: Record<PkdVersion, [string, number, number][]> = {
  '2007': [
    ['A', 1, 3], ['B', 5, 9], ['C', 10, 33], ['D', 35, 35], ['E', 36, 39], ['F', 41, 43], ['G', 45, 47], ['H', 49, 53],
    ['I', 55, 56], ['J', 58, 63], ['K', 64, 66], ['L', 68, 68], ['M', 69, 75], ['N', 77, 82], ['O', 84, 84], ['P', 85, 85],
    ['Q', 86, 88], ['R', 90, 93], ['S', 94, 96], ['T', 97, 98], ['U', 99, 99],
  ],
  '2025': [
    ['A', 1, 3], ['B', 5, 9], ['C', 10, 33], ['D', 35, 35], ['E', 36, 39], ['F', 41, 43], ['G', 46, 47], ['H', 49, 53],
    ['I', 55, 56], ['J', 58, 60], ['K', 61, 63], ['L', 64, 66], ['M', 68, 68], ['N', 69, 75], ['O', 77, 82], ['P', 84, 84],
    ['Q', 85, 85], ['R', 86, 88], ['S', 90, 93], ['T', 94, 96], ['U', 97, 98], ['V', 99, 99],
  ],
};
export const sectionOf = (version: PkdVersion, division: string) =>
  SECTIONS[version].find(([, a, b]) => +division >= a && +division <= b)?.[0] ?? null;
export const sectionOf2007 = (division: string) => sectionOf('2007', division);

const titleCaseFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
/** Działy PKD 2004, których nie ma w późniejszych wersjach (samochody, energia, usługi finansowe). */
const OLD_DIVISIONS: Record<string, string | undefined> = { '34': 'C', '40': 'D', '67': 'K' };
const PLACEHOLDER = /^(Sekcja|Dział|Grupa|Klasa|Podklasa) /;

/** Zapewnia istnienie podklasy (i jej rodziców) w słowniku danej wersji; zwraca id podklasy. */
export async function ensurePkd(sql: Sql, version: PkdVersion, code: string, name: string | null | undefined): Promise<number | null> {
  const m = code.match(/^(\d{2})\.(\d)(\d)\.([A-Z])$/);
  if (!m) return null;
  const [, dz, g, k] = m;
  const section = sectionOf(version, dz!) ?? OLD_DIVISIONS[dz!];
  if (!section) return null;
  const known = (c: string, fallback: string) =>
    (version === '2007' ? PKD2007_BY_CODE.get(c)?.name : PKD2025_BY_CODE.get(c)) ?? fallback;
  const levels: [string, string, string][] = [
    ['section', section, known(section, `Sekcja ${section}`)],
    ['division', dz!, known(dz!, `Dział ${dz}`)],
    ['group', `${dz}.${g}`, known(`${dz}.${g}`, `Grupa ${dz}.${g}`)],
    ['class', `${dz}.${g}${k}`, known(`${dz}.${g}${k}`, `Klasa ${dz}.${g}${k}`)],
    ['subclass', code, known(code, name ? titleCaseFirst(name) : `Podklasa ${code}`)],
  ];
  let parent: number | null = null;
  // kody spoza słownika (PKD 2004 ze starych wpisów) nie trafiają do branż; patrz pkd_code.official
  const official = version === '2007' ? PKD2007_SUBCLASSES.has(code) : PKD2025_BY_CODE.has(code);
  for (const [level, c, n] of levels) {
    const placeholder = PLACEHOLDER.test(n);
    const rows: { id: number }[] = await sql<{ id: number }[]>`
      insert into public.pkd_code (version, code, level, section, parent_id, name, official)
      values (${version}, ${c}, ${level}, ${section}, ${parent}, ${n}, ${official})
      on conflict (version, code) do update
        set name = case when public.pkd_code.name ~ '^(Sekcja|Dział|Grupa|Klasa|Podklasa) ' and ${!placeholder}
                        then excluded.name else public.pkd_code.name end,
            official = public.pkd_code.official or excluded.official
      returning id`;
    parent = rows[0]!.id;
  }
  return parent;
}

/** Zgodność wsteczna. */
export const ensurePkd2007 = (sql: Sql, code: string, name: string | null | undefined) => ensurePkd(sql, '2007', code, name);

/** Wgrywa pełny słownik PKD 2007: tworzy brakujące kody i zastępuje nazwy zastępcze urzędowymi. */
export async function importPkd2007(sql: Sql): Promise<{ inserted: number; renamed: number }> {
  let inserted = 0, renamed = 0;
  for (const e of PKD2007) {
    const section = e.level === 'section' ? e.code : sectionOf('2007', e.code.slice(0, 2));
    if (!section) continue;
    const parentCode = e.level === 'section' ? null
      : e.level === 'division' ? section
      : e.level === 'group' ? e.code.slice(0, 2)
      : e.level === 'class' ? e.code.slice(0, 4)
      : e.code.slice(0, 5);
    const [r] = await sql<{ created: boolean; renamed: boolean }[]>`
      with prev as (select name from public.pkd_code where version = '2007' and code = ${e.code})
      insert into public.pkd_code (version, code, level, section, parent_id, name, official)
      values ('2007', ${e.code}, ${e.level}, ${section},
              (select id from public.pkd_code where version = '2007' and code = ${parentCode}), ${e.name}, true)
      on conflict (version, code) do update
        set name = case when public.pkd_code.name ~ '^(Sekcja|Dział|Grupa|Klasa|Podklasa) ' then excluded.name else public.pkd_code.name end,
            parent_id = coalesce(public.pkd_code.parent_id, excluded.parent_id),
            official = true
      returning (xmax = 0) as created, coalesce((select name from prev), '') ~ '^(Sekcja|Dział|Grupa|Klasa|Podklasa) ' as renamed`;
    if (r?.created) inserted++; else if (r?.renamed) renamed++;
  }
  return { inserted, renamed };
}
