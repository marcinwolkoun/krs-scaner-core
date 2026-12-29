/**
 * Osoby z odpisu KRS w PDF (aktualnego lub pełnego) pobranego ręcznie
 * z wyszukiwarki KRS. Wejście: tekst z `pdftotext -layout` (poppler-utils).
 *
 * Odpis w PDF, w odróżnieniu od API KRS, podaje pełne imiona i nazwiska,
 * a dla obywateli polskich także PESEL (używany wyłącznie do HMAC).
 *
 * Pobieranie PDF nie jest automatyzowane: wyszukiwarka chroni je przed
 * robotami i tych zabezpieczeń nie obchodzimy.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { RelationRole } from '../connectors/core/canonical.js';
import { proxyKind, safeFunction } from '../connectors/krs/titles.js';
import { normalizeKrs } from '../lib/identifiers.js';
import { titleCase } from '../lib/pl.js';

export interface PdfPerson {
  firstName: string;
  secondNames: string | null;
  lastName: string;
  pesel: string | null;
  role: RelationRole;
  functionTitle: string | null;
  current: boolean;
  /** numer wpisu, którym osobę wprowadzono / wykreślono (tylko odpis pełny) */
  entryFrom: number | null;
  entryTo: number | null;
}

export interface KrsPdfExtract {
  krs: string | null;
  kind: 'aktualny' | 'pelny';
  asOf: string | null;
  persons: PdfPerson[];
}

interface Value { from: number | null; to: number | null; text: string }
interface Rec { fields: Map<number, Value[]>; dzial: number; rubryka: number }

const SOFT = /­/g;
const EMPTY = /^[\s\-*­]*$/;

/** Rola wg działu i rubryki odpisu. */
function roleOf(dzial: number, rubryka: number, fn: string | null): RelationRole | null {
  if (dzial === 1 && rubryka === 7) return 'shareholder';
  if (dzial === 2 && rubryka === 1) {
    const f = (fn ?? '').toUpperCase();
    if (/PREZES/.test(f) && !/WICE/.test(f)) return 'board_president';
    return 'board_member';
  }
  if (dzial === 2 && rubryka === 2) return 'supervisory_board';
  if (dzial === 2 && rubryka === 3) return 'proxy';
  if (dzial === 6 && rubryka === 1) return 'liquidator';
  return null;
}

const num = (s: string | undefined) => (s && s !== '-' ? Number(s) : null);

export function parseKrsPdfText(raw: string): KrsPdfExtract {
  const text = raw.replace(SOFT, '-');
  const full = /odpisowi pe[łl]nemu/i.test(text);
  const krs = normalizeKrs(text.match(/Numer KRS:\s*(\d{10})/)?.[1] ?? '');
  const asOfM = text.match(/Stan na dzień (\d{2})\.(\d{2})\.(\d{4})/);
  const asOf = asOfM ? `${asOfM[3]}-${asOfM[2]}-${asOfM[1]}` : null;

  const fieldRe = full
    ? /^\s*(?:(\d+)\s+)?(\d+)\.(.+?)\s{2,}(\d+|-)\s+(\d+|-)\s+(.*\S)\s*$/
    : /^\s*(?:(\d+)\s+)?(\d+)\.(.+?)\s{2,}(\S.*?)\s*$/;
  const contRe = /^\s{20,}(\d+|-)\s+(\d+|-)\s+(.*\S)\s*$/;

  let dzial = 0, rubryka = 0;
  const recs: Rec[] = [];
  let cur: Rec | null = null;
  let lastField: Value[] | null = null;

  for (let line of text.split('\n')) {
    line = line.replace(/\s+Strona \d+ z \d+\s*$/, '');
    if (/^\s*Strona \d+ z \d+\s*$/.test(line) || !line.trim()) continue;
    const d = line.match(/^\s*Dział (\d+)\s*$/);
    if (d) { dzial = Number(d[1]); rubryka = 0; cur = null; continue; }
    const r = line.match(/^\s*Rubryka (\d+)\b/);
    if (r) { rubryka = Number(r[1]); cur = null; continue; }
    if (/^\s*Podrubryka \d+/.test(line)) { cur = null; continue; }

    const f = line.match(fieldRe);
    if (f) {
      const fieldNo = Number(f[2]);
      const name = f[3]!;
      const value: Value = full
        ? { from: num(f[4]), to: num(f[5]), text: f[6]!.trim() }
        : { from: null, to: null, text: f[4]!.trim() };
      if (fieldNo === 1 && /Nazwisko/i.test(name)) {
        cur = { fields: new Map(), dzial, rubryka };
        recs.push(cur);
      }
      if (cur) {
        lastField = [value];
        cur.fields.set(fieldNo, lastField);
      }
      continue;
    }
    if (full && cur && lastField) {
      const c = line.match(contRe);
      if (c) lastField.push({ from: num(c[1]), to: num(c[2]), text: c[3]!.trim() });
    }
  }

  const currentOf = (vals: Value[] | undefined): Value | null =>
    vals?.find((v) => v.to === null) ?? vals?.at(-1) ?? null;

  const persons: PdfPerson[] = [];
  for (const rec of recs) {
    const lastV = currentOf(rec.fields.get(1));
    const firstV = currentOf(rec.fields.get(2));
    if (!lastV || !firstV || EMPTY.test(firstV.text)) continue; // osoba prawna albo brak imion
    const peselRaw = currentOf(rec.fields.get(3))?.text ?? '';
    const fnField = rec.dzial === 2 && rec.rubryka === 1 ? currentOf(rec.fields.get(5))?.text ?? null : null;
    const role = roleOf(rec.dzial, rec.rubryka, fnField);
    if (!role) continue;
    const [first, ...rest] = firstV.text.split(/\s+/);
    const proxyText = rec.dzial === 2 && rec.rubryka === 3 ? currentOf(rec.fields.get(4))?.text ?? null : null;
    persons.push({
      firstName: titleCase(first!),
      secondNames: rest.length ? titleCase(rest.join(' ')) : null,
      lastName: titleCase(lastV.text.replace(/\s+/g, '-')),
      pesel: peselRaw.match(/^(\d{11})\b/)?.[1] ?? null,
      role,
      functionTitle: fnField ? safeFunction(fnField) : proxyKind(proxyText),
      current: full ? lastV.to === null : true,
      entryFrom: lastV.from,
      entryTo: lastV.to,
    });
  }
  return { krs, kind: full ? 'pelny' : 'aktualny', asOf, persons };
}

/** Tekst z PDF przez `pdftotext` (wymaga poppler-utils); MSiG czytamy w trybie raw. */
export async function pdfToText(path: string, mode: 'layout' | 'raw' = 'layout'): Promise<string> {
  const { stdout } = await promisify(execFile)('pdftotext', [`-${mode}`, '-enc', 'UTF-8', path, '-'], { maxBuffer: 256 * 1024 * 1024 });
  return stdout;
}
