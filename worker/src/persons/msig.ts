/**
 * Wpisy KRS ogłoszone w Monitorze Sądowym i Gospodarczym (MSiG).
 *
 * Wejście: tekst numeru MSiG z `pdftotext -raw` (kolejność czytania łamów).
 * Dział "XV. WPISY DO KRAJOWEGO REJESTRU SĄDOWEGO" zawiera pozycje w formie:
 *   Poz. 5. NAZWA. KRS 0001144829. SĄD ..., wpis do rejestru: 17.12.2024.
 *   W dniu 17.12.2024 dokonano wpisu do rejestru KRS nr 1 następującej treści:
 *   Dz. 1. Rub. 7. Dane wspólników [wykreślić:|wpisać:] 1 1. NAZWISKO 2. IMIONA 3. PESEL 5. ...
 * Z tego wyciągamy zdarzenia osób: powołanie/wpis (add) i wykreślenie (remove).
 *
 * Przeniesienia wyrazów: "MAG-\nDALENA" łączymy bez dywizu, ale dla nazwisk
 * zostawiamy wariant z dywizem (nazwisko dwuczłonowe złamane na dywizie).
 */
import type { RelationRole } from '../connectors/core/canonical.js';
import { proxyKind, safeFunction } from '../connectors/krs/titles.js';
import { titleCase } from '../lib/pl.js';

export interface MsigPersonEvent {
  position: number;
  krs: string;
  entryNo: number | null;
  entryDate: string | null;
  op: 'add' | 'remove';
  role: RelationRole;
  functionTitle: string | null;
  firstName: string;
  secondNames: string | null;
  lastName: string;
  /** wariant nazwiska, gdy wiersz złamano na dywizie (np. Kowalska-Nowak vs Kowalskanowak) */
  lastNameAlt: string | null;
  pesel: string | null;
}

export interface MsigIssueParse {
  entries: number;
  events: MsigPersonEvent[];
  warnings: string[];
}

const SH = '­'; // znacznik przeniesienia (soft hyphen)
const UP = 'A-ZĄĆĘŁŃÓŚŹŻ';
/** Także litery spoza polskiego alfabetu (Š, Č, É, Ü), bo wspólnicy bywają cudzoziemcami. */
const NAME_RE = new RegExp(`^\\p{Lu}[\\p{Lu}${SH}' \\-]*$`, 'u');

const HEADER_RES = [
  /^MONITOR SĄDOWY I GOSPODARCZY\b.*$/,
  /^MSiG \d+\/\d{4}\b.*$/,
  /^\d{1,2} [A-ZĄĆĘŁŃÓŚŹŻ]+ \d{4} R\.$/,
  /^– \d+ –$/,
  /^(?:[A-ZĄĆĘŁŃÓŚŹŻ0-9.] ){6,}/, // nagłówek rozstrzelony "X V. W P I S Y ..."
];

/**
 * pdftotext gubi odstępy tam, gdzie w druku są wąskie („Rub.7.Dane”, „2 1.NOWAK”, „KRS0000…”), a nowsze
 * wersje popplera robią to częściej. Przywracamy je po numerach, bo od nich zależy podział wpisu na pola.
 */
export function restoreSpaces(raw: string): string {
  return raw
    .replace(/\b(Dz|Rub|Poz)\.(?=\d)/g, '$1. ')
    .replace(/\b((?:Dz|Rub|Poz)\. \d+)\.(?=\S)/g, '$1. ')
    // do ok. 2007 r. drukowano „Dz. 1 Rub. 7 Wspólnicy”, bez kropki po numerze
    .replace(/\b((?:Dz|Rub)\.\s\d{1,2})(?=\s)/g, '$1.')
    .replace(/\bKRS(?=\d{10}\b)/g, 'KRS ')
    .replace(new RegExp(`(^|[\\s(])(\\d{1,3})\\.(?=\\p{L})`, 'gmu'), '$1$2. ');
}

/** Wycina dział XV i skleja wiersze (z obsługą przeniesień). */
export function krsSection(source: string): string | null {
  // znak wodny pobranego numeru (odbiorca i identyfikator) wpada w środek wpisów
  const raw = restoreSpaces(source.replace(/^Odbiorca:\s*\*\s*ID:\s*\S+_\d+_\d+_\d+\s*$/gm, ''));
  const starts = [...raw.matchAll(/^XV\.\s*WPISY DO KRAJOWEGO REJESTRU SĄDOWEGO\s*$/gm)];
  const start = starts.at(-1);
  // W części dawnych numerów nagłówek działu jest rozbity. Wpis i tak poznajemy po numerze KRS i sądzie, więc czytamy całość.
  if (!start && !/KRS \d{10}\.[^.]*SĄD/.test(raw)) return null;
  let body = start ? raw.slice(start.index! + start[0].length) : raw;
  const end = body.search(/^Cena brutto:/m);
  if (end >= 0) body = body.slice(0, end);
  const lines = body.split('\n').map((l) => l.trim()).filter((l) => l && !HEADER_RES.some((re) => re.test(l)));
  // Sklejanie linii; testy dotyczą tylko końca poprzedniej linii (wcześniej regex po całym tekście = O(n²),
  // duże numery MSiG przetwarzały się dziesiątki minut).
  const letterDash = new RegExp(`[${UP}a-ząćęłńóśźż]-$`);
  const letterStart = new RegExp(`^[${UP}a-ząćęłńóśźż]`);
  const parts: string[] = [];
  for (const l of lines) {
    const prev = parts.at(-1);
    if (prev !== undefined && prev.endsWith('-') && letterDash.test(prev.slice(-2)) && letterStart.test(l)) {
      parts[parts.length - 1] = prev.slice(0, -1) + SH + l;
    } else {
      parts.push(l);
    }
  }
  return parts.join(' ');
}

const plain = (s: string) => s.replaceAll(SH, '');
const withDash = (s: string) => s.replaceAll(SH, '-');
const isoDate = (d: string | undefined) => (d ? d.replace(/^(\d{2})\.(\d{2})\.(\d{4})$/, '$3-$2-$1') : null);

/** Pola pozycji "1 1. X 2. Y 3. Z" -> Map(1->X, 2->Y, 3->Z). */
function fieldsOf(item: string): Map<number, string> {
  const m = new Map<number, string>();
  const re = /(?:^|\s)(\d{1,2})\.\s/g;
  const marks: { n: number; at: number; len: number }[] = [];
  let x: RegExpExecArray | null;
  let expect = 1;
  while ((x = re.exec(item))) {
    const n = Number(x[1]);
    // numery pól rosną; liczba mniejsza od oczekiwanej to część wartości (np. "2. 000")
    if (n >= expect && n <= expect + 6) { marks.push({ n, at: x.index, len: x[0].length }); expect = n + 1; }
  }
  marks.forEach((mk, i) => {
    const end = marks[i + 1]?.at ?? item.length;
    m.set(mk.n, item.slice(mk.at + mk.len, end).trim());
  });
  return m;
}

/** Dzieli tekst rubryki na pozycje zaczynające się od "<lp> 1. ". */
function itemsOf(seg: string): string[] {
  const starts = [...seg.matchAll(/(?:^|\s)(\d{1,3}) 1\.\s/g)].map((m) => m.index!);
  return starts.map((s, i) => seg.slice(s, starts[i + 1] ?? seg.length).trim().replace(/^\d{1,3}\s/, ''));
}

function roleOf(dz: number, rub: number, fn: string | null): RelationRole | null {
  if (dz === 1 && rub === 7) return 'shareholder';
  if (dz === 2 && rub === 1) {
    const f = (fn ?? '').toUpperCase();
    return /PREZES/.test(f) && !/WICE/.test(f) ? 'board_president' : 'board_member';
  }
  if (dz === 2 && rub === 2) return 'supervisory_board';
  if (dz === 2 && rub === 3) return 'proxy';
  if (dz === 6 && rub === 1) return 'liquidator';
  return null;
}

/** Części rubryki, które opisują osoby: w Dz.2 Rub.1/2 i Dz.6 Rub.1 dopiero po "PRub.". */
function personPart(dz: number, rub: number, text: string): string | null {
  if (dz === 1 && rub === 7) return text.split(/\sPRub\.\s/)[0] ?? text; // PRub. w Rub.7 to wkłady, nie osoby
  if ((dz === 2 && (rub === 1 || rub === 2)) || (dz === 6 && rub === 1)) {
    const i = text.search(/(?:^|\s)PRub\.\s/);
    return i < 0 ? null : text.slice(i).replace(/^\s*PRub\.\s*(?:Dane osób[^0-9]*?(?=\d))?/, '');
  }
  if (dz === 2 && rub === 3) return text;
  return null;
}

const NAME_END = '(?=\\s\\d{1,2}\\.\\s|\\s(?:wykreślić|wpisać):|\\sPRub\\.|$)';

/**
 * Zmiana danych wspólnika: „1 (dla pozycji: 1. NAZWISKO 2. IMIONA 3. PESEL) wykreślić: 5. … wpisać: 5. …”.
 * Osoba nadal jest wspólnikiem, więc to dla nas wpisanie, z nowym nazwiskiem lub imieniem, jeśli je zmieniono.
 */
function changedShareholders(seg: string, base: Pick<MsigPersonEvent, 'position' | 'krs' | 'entryNo' | 'entryDate'>): MsigPersonEvent[] {
  const marks = [...seg.matchAll(/\(dla pozycji:?\s*([^)]*)\)/g)];
  return marks.flatMap((m, i) => {
    const f = fieldsOf(m[1]!.replace(/\s*(?<!\d)(\d{1,2})\.\s*/g, ' $1. '));
    const tail = seg.slice(m.index! + m[0].length, marks[i + 1]?.index ?? seg.length).split(/\sPRub\.\s/)[0]!.split(/\s\d{1,3} 1\.\s/)[0]!;
    const next = (n: number) => tail.match(new RegExp(`wpisać:\\s${n}\\.\\s(.*?)${NAME_END}`))?.[1]?.trim()
      // układ z lat 2001–2004: „zmienić: … 1. STARE na NOWE”
      ?? tail.match(new RegExp(`^\\s*(?:.*\\s)?${n}\\.\\s[\\p{Lu}${SH}' -]+\\sna\\s([\\p{Lu}${SH}' -]+?)${NAME_END}`, 'u'))?.[1]?.trim();
    const pesel = plain(f.get(3) ?? '').replace(/\s/g, '').match(/^\d{11}$/)?.[0];
    const names = personNames(next(1) ?? f.get(1), next(2) ?? f.get(2));
    // bez numeru PESEL nie wiadomo, czy pozycja dotyczy osoby, czy firmy
    return pesel && names ? [{ ...base, op: 'add' as const, role: 'shareholder' as const, functionTitle: null, ...names, pesel }] : [];
  });
}

function personNames(last: string | undefined, first: string | undefined) {
  if (!last || !first || !NAME_RE.test(first) || !NAME_RE.test(last)) return null;
  const [fn1, ...fnRest] = plain(first).split(/\s+/);
  const lastPlain = titleCase(plain(last).replace(/\s+/g, '-'));
  const lastDash = titleCase(withDash(last).replace(/\s+/g, '-'));
  return {
    firstName: titleCase(fn1!), secondNames: fnRest.length ? titleCase(fnRest.join(' ')) : null,
    lastName: lastPlain, lastNameAlt: lastDash !== lastPlain ? lastDash : null,
  };
}

/** Początek treści wpisu; słowa bywają przeniesione do następnego wiersza. */
const BODY_RE = new RegExp([...'następującej'].join(`${SH}?`) + `\\s?` + [...'treści'].join(`${SH}?`) + ':');

export function parseMsigIssue(raw: string): MsigIssueParse {
  const warnings: string[] = [];
  const sec = krsSection(raw);
  if (!sec) return { entries: 0, events: [], warnings: ['Brak działu XV (wpisy KRS) w numerze'] };

  const posStarts = [...sec.matchAll(/(?:^|\s)Poz\.\s(\d+)\.\s?/g)];
  const events: MsigPersonEvent[] = [];
  for (let i = 0; i < posStarts.length; i++) {
    const p = posStarts[i]!;
    const text = sec.slice(p.index! + p[0].length, posStarts[i + 1]?.index ?? sec.length);
    const position = Number(p[1]);
    const krs = plain(text).match(/KRS\s(\d{10})/)?.[1];
    if (!krs) { warnings.push(`Poz. ${position}: brak numeru KRS`); continue; }
    const t = plain(text);
    const entryDate = isoDate(t.match(/W dniu (\d{2}\.\d{2}\.\d{4}) dokonano wpisu/)?.[1]);
    const entryNo = Number(t.match(/do rejestru KRS nr (\d+) następującej treści/)?.[1]) || null;
    const intro = BODY_RE.exec(text);
    if (!intro) continue;
    const body = text.slice(intro.index + intro[0].length);

    // rubryki: "Dz. 2. Rub. 1." albo samo "Rub. 7." (dział bez zmian)
    const rubs = [...body.matchAll(/(?:Dz\.\s(\d+)\.\s)?(?<!P)Rub\.\s(\d+)\./g)];
    let dz = 0;
    rubs.forEach((r, k) => {
      if (r[1]) dz = Number(r[1]);
      const rub = Number(r[2]);
      const seg = body.slice(r.index! + r[0].length, rubs[k + 1]?.index ?? body.length);
      if (dz === 1 && rub === 7) events.push(...changedShareholders(seg, { position, krs, entryNo, entryDate }));
      // operacje w rubryce; bez znacznika = wpis pierwszy (add)
      const ops = [...seg.matchAll(/(wykreślić|wpisać):/g)];
      const parts: { op: 'add' | 'remove'; text: string }[] = ops.length
        ? ops.map((o, j) => ({ op: o[1] === 'wykreślić' ? 'remove' as const : 'add' as const, text: seg.slice(o.index! + o[0].length, ops[j + 1]?.index ?? seg.length) }))
        : [{ op: 'add', text: seg }];
      // w kolejnych wpisach "PRub. Dane osób ..." stoi przed "wykreślić:/wpisać:"
      const prubFirst = ops.length > 0 && /(?:^|\s)PRub\.\s/.test(seg.slice(0, ops[0]!.index));
      for (const part of parts) {
        const pp = personPart(dz, rub, prubFirst && !/(?:^|\s)PRub\.\s/.test(part.text) ? `PRub. ${part.text}` : part.text);
        if (!pp) continue;
        for (const item of itemsOf(pp)) {
          const f = fieldsOf(item);
          const names = personNames(f.get(1), f.get(2));
          if (!names) continue;
          const peselRaw = plain(f.get(3) ?? '').replace(/\s/g, '');
          const pesel = /^\d{11}/.test(peselRaw) ? peselRaw.slice(0, 11) : null;
          const fn = dz === 2 && rub === 1 ? plain(f.get(5) ?? '') || null
            : dz === 2 && rub === 3 ? plain(f.get(4) ?? '') || null : null;
          const role = roleOf(dz, rub, fn);
          if (!role) continue;
          events.push({
            position, krs, entryNo, entryDate, op: part.op, role, functionTitle: role === 'proxy' ? proxyKind(fn) : safeFunction(fn),
            ...names, pesel,
          });
        }
      }
    });
  }
  return { entries: posStarts.length, events, warnings };
}
