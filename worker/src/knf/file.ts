/** Plik knf.json z gałęzi dane-knf: sprawdzamy go w całości, zanim zastąpi listę w bazie. */
import type { KnfWarning } from './warnings.js';

const OUTCOMES = ['convicted', 'conditional', 'dismissed', 'other', null];

export function parseKnfFile(raw: string, now = new Date()): { fetchedAt: Date; sections: number; entries: number; rows: KnfWarning[] } {
  const d = JSON.parse(raw) as { fetchedAt?: string; sections?: number; entries?: number; rows?: KnfWarning[] };
  const fetchedAt = new Date(d.fetchedAt ?? '');
  const { sections = 0, entries = 0, rows = [] } = d;
  // data z przyszłości trzymałaby starą listę na stronie dłużej niż 14 dni
  if (!(fetchedAt.getTime() <= now.getTime() + 3_600_000)) throw new Error(`Plik KNF: zła data pobrania ${String(d.fetchedAt)}`);
  if (sections < 8 || entries < 300 || rows.length < 100) throw new Error(`Lista KNF wygląda na niepełną: tabel ${sections}, wpisów ${entries}, z numerem KRS ${rows.length}`);
  const bad = rows.find((r) => !/^0\d{9}$/.test(r.krs) || !/^[a-z_]+$/.test(r.kind) || !['knf', 'other', null].includes(r.startedBy) || !OUTCOMES.includes(r.outcome) || !Number.isInteger(r.firms));
  if (bad) throw new Error(`Plik KNF: nieprawidłowy wiersz ${JSON.stringify(bad).slice(0, 200)}`);
  return { fetchedAt, sections, entries, rows };
}
