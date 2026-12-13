/**
 * Słownik PKD uzupełniany z danych KRS. Odpis podaje kod podklasy i jej oficjalną
 * nazwę; brakujące poziomy wyżej (sekcja, dział, grupa, klasa) tworzymy z nazwą
 * zastępczą, którą nadpisze import pełnego słownika GUS (`npm run pkd:import`).
 */
import type { Sql } from './db.js';

/** PKD 2007: zakresy działów w sekcjach. */
const SECTIONS_2007: [string, number, number][] = [
  ['A', 1, 3], ['B', 5, 9], ['C', 10, 33], ['D', 35, 35], ['E', 36, 39], ['F', 41, 43], ['G', 45, 47], ['H', 49, 53],
  ['I', 55, 56], ['J', 58, 63], ['K', 64, 66], ['L', 68, 68], ['M', 69, 75], ['N', 77, 82], ['O', 84, 84], ['P', 85, 85],
  ['Q', 86, 88], ['R', 90, 93], ['S', 94, 96], ['T', 97, 98], ['U', 99, 99],
];
export const sectionOf2007 = (division: string) => SECTIONS_2007.find(([, a, b]) => +division >= a && +division <= b)?.[0] ?? null;

const titleCaseFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

/** Zapewnia istnienie podklasy (i jej rodziców) w słowniku; zwraca id podklasy. */
export async function ensurePkd2007(sql: Sql, code: string, name: string | null | undefined): Promise<number | null> {
  const m = code.match(/^(\d{2})\.(\d)(\d)\.([A-Z])$/);
  if (!m) return null;
  const [, dz, g, k, p] = m;
  const section = sectionOf2007(dz!);
  if (!section) return null;
  const levels: [string, string, string][] = [
    ['section', section, `Sekcja ${section}`],
    ['division', dz!, `Dział ${dz}`],
    ['group', `${dz}.${g}`, `Grupa ${dz}.${g}`],
    ['class', `${dz}.${g}${k}`, `Klasa ${dz}.${g}${k}`],
    ['subclass', code, name ? titleCaseFirst(name) : `Podklasa ${code}`],
  ];
  let parent: number | null = null;
  for (const [level, c, n] of levels) {
    const rows: { id: number }[] = await sql<{ id: number }[]>`
      insert into public.pkd_code (version, code, level, section, parent_id, name)
      values ('2007', ${c}, ${level}, ${section}, ${parent}, ${n})
      on conflict (version, code) do update
        set name = case when public.pkd_code.name like 'Podklasa %' and excluded.level = 'subclass' and ${!!name}
                        then excluded.name else public.pkd_code.name end
      returning id`;
    parent = rows[0]!.id;
  }
  return parent;
}
