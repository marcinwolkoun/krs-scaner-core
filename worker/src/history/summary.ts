/**
 * Skrót historii spółki z odpisu pełnego KRS (OdpisPelny): dawne nazwy, adresy, kapitał, byli wspólnicy
 * będący spółkami i ostatnie złożone sprawozdanie. Każda wartość w odpisie ma numer wpisu, który ją wprowadził
 * (nrWpisuWprow) i ewentualnie wykreślił (nrWpisuWykr). Osób fizycznych nie przenosimy: bierzemy tylko
 * wspólników z nazwą i numerem KRS.
 */
import { currentProceeding } from '../connectors/krs/status.js';

type Obj = Record<string, unknown>;
export type Span = [value: string, from: string | null, to: string | null];
export interface HistorySummary {
  krs: string; entry_no: number; as_of: string | null; entries: number;
  fs_period: string | null; fs_entry: string | null;
  /** stan z działu 6; o wykreśleniu decyduje odpis aktualny */
  status: 'active' | 'in_bankruptcy' | 'in_liquidation' | 'in_restructuring' | 'suspended';
  status_since: string | null;
  data: { names?: Span[]; addresses?: Span[]; capital?: Span[] };
  /** nazwy, których spółka już nie używa */
  names: Span[];
  /** byli wspólnicy: [KRS, nazwa, udziały, od, do] */
  holders: [krs: string, name: string, shares: string | null, from: string | null, to: string | null][];
}

/** Przy współwłasności sąd dopisuje, z kim: nazwisk współwłaścicieli nie przenosimy, zostaje liczba i wartość udziałów. */
export const sharesOnly = (t: string): string =>
  t.replace(/[\s,;(–-]*(?:(?:we|na|w|jako)\s+)*(?:współ|wspóln|małż|ustawow|majątk|spadk|łącznie z|razem z).*$/iu, '').slice(0, 200);

const isObj = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);
const list = (x: unknown): Obj[] => (Array.isArray(x) ? x.filter(isObj) : []);
const text = (x: unknown) => (x == null ? '' : String(x).replace(/\s+/g, ' ').trim());
const isoDate = (pl: unknown): string | null => { const m = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(text(pl)); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };
const HOLDER_KEYS = /^(wspolnicy|jedynyAkcjonariusz|komplementariusz|komandytariusz|akcjonariusz)/i;

function address(v: Obj): string {
  const street = [text(v.ulica), text(v.nrDomu)].filter(Boolean).join(' ') + (text(v.nrLokalu) ? `/${text(v.nrLokalu)}` : '');
  return [street, [text(v.kodPocztowy), text(v.miejscowosc)].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}
function amount(v: Obj): string {
  const n = Number(text(v.wartosc).replace(/\s/g, '').replace(',', '.'));
  if (!text(v.wartosc) || !Number.isFinite(n)) return '';
  const cur = text(v.waluta) || 'PLN';
  return cur === 'PLN' ? String(n) : `${n} ${cur}`;
}

export function summarizeHistory(raw: unknown): HistorySummary | null {
  const odpis = isObj(raw) && isObj(raw.odpis) ? raw.odpis : null;
  if (!odpis || !isObj(odpis.dane)) return null;
  const head = isObj(odpis.naglowekP) ? odpis.naglowekP : isObj(odpis.naglowekS) ? odpis.naglowekS : {};
  const krs = text(head.numerKRS).padStart(10, '0');
  if (!/^\d{10}$/.test(krs) || /^0+$/.test(krs)) return null;
  const dates = new Map<number, string | null>();
  for (const w of list(head.wpis)) dates.set(Number(w.numerWpisu), isoDate(w.dataWpisu));
  if (!dates.size) return null;
  const dateOf = (no: unknown) => (no == null ? null : dates.get(Number(no)) ?? null);

  /** Kolejne wartości pola; powtórzenie tej samej wartości (poprawka pisowni wpisu) skleja się w jeden okres. */
  const spans = (versions: unknown, value: (v: Obj) => string): Span[] => {
    const out: Span[] = [];
    for (const v of list(versions).sort((a, b) => Number(a.nrWpisuWprow) - Number(b.nrWpisuWprow))) {
      const t = value(v);
      if (!t) continue;
      const prev = out.at(-1);
      if (prev && prev[0] === t) prev[2] = dateOf(v.nrWpisuWykr);
      else out.push([t, dateOf(v.nrWpisuWprow), dateOf(v.nrWpisuWykr)]);
    }
    return out;
  };

  const d1 = isObj(odpis.dane.dzial1) ? odpis.dane.dzial1 : {};
  const sub = (o: Obj, k: string): Obj => (isObj(o[k]) ? o[k] : {});
  const names = spans({ ...sub(d1, 'danePodmiotuZagranicznego'), ...sub(d1, 'danePodmiotu') }.nazwa, (v) => text(v.nazwa));
  const addresses = spans({ ...sub(d1, 'siedzibaIAdresPodmiotuZagranicznego'), ...sub(d1, 'siedzibaIAdres') }.adres, address);
  const capital = spans(sub(d1, 'kapital').wysokoscKapitaluZakladowego ?? sub(d1, 'kapitalPSA').wysokoscKapitaluAkcyjnego, amount);

  const holders: HistorySummary['holders'] = [];
  const active = new Set<string>();
  for (const [key, group] of Object.entries(d1)) {
    if (!HOLDER_KEYS.test(key)) continue;
    for (const m of list(group)) {
      if ('nazwisko' in m || 'imiona' in m) continue; // osoba fizyczna
      const nameV = list(m.nazwa), krsNo = text(list(m.krs).at(-1)?.krs).replace(/\D/g, '');
      const name = text(nameV.at(-1)?.nazwa);
      if (!name || !krsNo || krsNo.length > 10) continue;
      const id = krsNo.padStart(10, '0');
      if (nameV.some((v) => v.nrWpisuWykr == null)) { active.add(id); continue; }
      const from = Math.min(...nameV.map((v) => Number(v.nrWpisuWprow))), to = Math.max(...nameV.map((v) => Number(v.nrWpisuWykr)));
      holders.push([id, name, sharesOnly(text(list(m.posiadaneUdzialy).at(-1)?.posiadaneUdzialy)) || null, dateOf(from), dateOf(to)]);
    }
  }

  const filings = list(sub(isObj(odpis.dane.dzial3) ? odpis.dane.dzial3 : {}, 'wzmiankiOZlozonychDokumentach').wzmiankaOZlozeniuRocznegoSprawozdaniaFinansowego)
    .flatMap((w) => list(w.pozycja))
    .map((p) => ({ end: isoDate([...text(p.zaOkresOdDo).matchAll(/\d{2}\.\d{2}\.\d{4}/g)].at(-1)?.[0]), entry: dateOf(p.nrWpisuWprow) }))
    .filter((f): f is { end: string; entry: string | null } => !!f.end && f.end < '2100')
    .sort((a, b) => b.end.localeCompare(a.end));

  const proceeding = currentProceeding(odpis.dane.dzial6);
  const several = (s: Span[]) => (s.length > 1 ? s : undefined);
  const data = Object.fromEntries(Object.entries({ names: several(names), addresses: several(addresses), capital: several(capital) }).filter(([, v]) => v)) as HistorySummary['data'];
  const current = names.at(-1)?.[0];
  return {
    krs, entry_no: Math.max(...dates.keys()), as_of: isoDate(head.stanZDnia), entries: dates.size,
    fs_period: filings[0]?.end ?? null, fs_entry: filings[0]?.entry ?? null, data,
    status: proceeding?.status ?? 'active', status_since: proceeding?.since ?? null,
    names: names.filter((s) => s[2] && s[0] !== current),
    // wspólnik, który wrócił albo zmienił tylko liczbę udziałów, nadal jest wspólnikiem
    holders: holders.filter((h) => !active.has(h[0]) && h[4]),
  };
}
