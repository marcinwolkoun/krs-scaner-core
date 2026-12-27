/** Plik sankcje.json z gałęzi dane-sankcje: sprawdzamy go w całości, zanim odświeży listę w bazie. */
import type { SanctionedCompany } from './lista.js';

export interface SanctionsFile { fetchedAt: Date; updatedOn: string; entries: number; removed: number; rows: SanctionedCompany[] }

const DAY = /^20\d\d-(0[1-9]|1[0-2])-([0-2]\d|3[01])$/;
const id = (v: unknown, re: RegExp) => v === null || (typeof v === 'string' && re.test(v));

export function parseSanctionsFile(raw: string, now = new Date()): SanctionsFile {
  const d = JSON.parse(raw) as { fetchedAt?: string; updatedOn?: string; entries?: number; removed?: number; rows?: SanctionedCompany[] };
  const fetchedAt = new Date(d.fetchedAt ?? '');
  const { updatedOn = '', entries = 0, removed = 0, rows = [] } = d;
  // data z przyszłości trzymałaby starą listę na stronie dłużej niż 7 dni
  if (!(fetchedAt.getTime() <= now.getTime() + 3_600_000)) throw new Error(`Plik sankcji: zła data pobrania ${String(d.fetchedAt)}`);
  if (!DAY.test(updatedOn)) throw new Error('Plik sankcji: brak daty zmiany listy');
  // lista ma ponad 130 podmiotów; mniej oznacza zmianę układu strony, nie masowe wykreślenia (te zostają w tabeli z datą)
  if (entries < 100 || rows.length < 20) throw new Error(`Lista sankcyjna wygląda na niepełną: podmiotów ${entries}, spółek ${rows.length}`);
  const bad = rows.find((r) => !id(r.krs, /^0\d{9}$/) || !id(r.nip, /^\d{10}$/) || (r.krs === null) === (r.nip === null) || !DAY.test(r.listedOn));
  if (bad) throw new Error(`Plik sankcji: nieprawidłowy wiersz ${JSON.stringify(bad).slice(0, 200)}`);
  return { fetchedAt, updatedOn, entries, removed, rows };
}
