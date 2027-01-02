/**
 * Parser e-sprawozdań finansowych (struktury logiczne MF: JednostkaInna,
 * JednostkaMala, JednostkaMikro, SkonsolidowanaJednostkaInna,
 * JednostkaOp, w złotych lub w tysiącach).
 *
 * Mała, mikro i OPP nazywają części pliku „BilansJednostkaMala”, „RZiSJednostkaMikro” itd. i mogą użyć
 * wzoru większej jednostki, więc numerację (`layout`) bierzemy z nazwy części, a nie z typu jednostki.
 *
 * Podejście generyczne: każdy element, który ma dzieci dtsf:KwotaA / KwotaB,
 * to pozycja sprawozdania. Kod pozycji kanonicznej = prefiks sprawozdania +
 * nazwa lokalna elementu (np. 'BS.Aktywa_B_III_1_C', 'PL.POR.A_IV',
 * 'CF.POSR.A_II_1'). Nazwy elementów w schematach MF odpowiadają numeracji
 * załącznika nr 1 do ustawy o rachunkowości, więc ten sam kod oznacza tę
 * samą pozycję w każdej wersji schematu, a nowe wersje XSD nie wymagają
 * zmian w parserze, tylko ewentualnych etykiet w fs_position.
 */
import { XMLParser } from 'fast-xml-parser';
import { isValidNip, normalizeKrs } from '../lib/identifiers.js';

export type SchemaFamily =
  | 'jednostka_inna' | 'jednostka_mala' | 'jednostka_mikro' | 'jednostka_op'
  | 'bank' | 'insurance' | 'investment_fund' | 'consolidated' | 'other';

/** Wzór numeracji pozycji: załączniki 1, 5, 4 i 6 do ustawy o rachunkowości oraz sprawozdanie skonsolidowane. */
export type Layout = 'inna' | 'mala' | 'mikro' | 'op' | 'skon';

/** Pozycja dopisana przez jednostkę pod pozycją wzoru. */
export interface DetailLine { parent: string; depth: number; label: string; current: number | null; prior: number | null }
export interface Attachment { name: string; description: string | null; base64: string }
export interface TaxLine { label: string; key: string; depth: number; current: number | null; prior: number | null }
/** Część opisowa sprawozdania. */
export interface StatementNotes {
  goingConcern: boolean | null;
  /** true = jednostka wskazała okoliczności zagrażające kontynuacji działalności. */
  concernThreat: boolean | null;
  concernText: string | null;
  policies: { title: string; text: string }[];
  texts: string[];
  attachments: Attachment[];
  tax: TaxLine[];
}

export interface ParsedLine { code: string; current: number | null; prior: number | null }

export interface ParsedStatement {
  schemaCode: string;            // np. 'JednostkaInnaWZlotych'
  schemaVersion: string | null;  // atrybut wersjaSchemy, np. '1-2'
  schemaFamily: SchemaFamily;
  amountsUnit: 1 | 1000;
  isConsolidated: boolean;
  periodStart: string;
  periodEnd: string;
  preparedAt: string | null;
  companyName: string | null;
  krs: string | null;
  nip: string | null;
  pkd: string | null;
  plVariant: 'comparative' | 'calculation' | null;
  cfMethod: 'indirect' | 'direct' | null;
  lines: ParsedLine[];           // wartości już przeliczone na PLN
  layout: { bs: Layout; pl: Layout };
  details: DetailLine[];
  notes: StatementNotes;
  warnings: string[];
}

type Node = Record<string, unknown>;

// Kod systemowy MF → rodzina. SKOK pozostaje w dotychczasowej rodzinie bankowej.
const sectorForms = new Map<string, 'bank' | 'insurance'>();

const xml = new XMLParser({
  removeNSPrefix: true,
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  parseTagValue: false,
  trimValues: true,
  isArray: () => false,
});

// MF, wariant (2), CRWDE 13826/13825 (zł/tys. zł).
sectorForms.set('SFBNK', 'bank');

const STATEMENT_PREFIX: Record<string, { prefix: string; variant?: 'comparative' | 'calculation'; cf?: 'indirect' | 'direct' }> = {
  RZiSPor: { prefix: 'PL.POR', variant: 'comparative' },
  RZiSKalk: { prefix: 'PL.KALK', variant: 'calculation' },
  PrzeplywyPosr: { prefix: 'CF.POSR', cf: 'indirect' },
  PrzeplywyBezp: { prefix: 'CF.BEZP', cf: 'direct' },
};

// MF, wariant (2), CRWDE 13832/13833, 13831/13828 (zł/tys. zł).
sectorForms.set('SFSKOK', 'bank');
sectorForms.set('SFMSKOK', 'bank');

/** Kwoty w XML mają kropkę dziesiętną; tolerujemy też przecinek i spacje. */
export function toNumber(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null;
  const s = String(typeof v === 'object' ? (v as Node)['#text'] ?? '' : v).replace(/\s/g, '').replace(',', '.');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function text(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v === 'object') {
    const t = (v as Node)['#text'];
    return t === undefined ? null : String(t).trim() || null;
  }
  return String(v).trim() || null;
}

// MF, wariant (2), CRWDE 13848/13847 (zł/tys. zł).
sectorForms.set('SFZUR', 'insurance');

const partKey = (n: Node, ...names: string[]) => Object.keys(n).find((k) => names.some((p) => k === p || k.startsWith(`${p}Jednostka`)));

/** Wzór numeracji z nazwy części (np. BilansJednostkaMala), a bez dopisku z typu sprawozdania. */
function layoutOf(key: string | undefined, family: SchemaFamily): Layout {
  const m = key?.match(/Jednostka(Inna|Mala|Mikro|Op)$/)?.[1];
  if (m) return m.toLowerCase() as Layout;
  return family === 'consolidated' ? 'skon' : family === 'jednostka_mala' ? 'mala' : family === 'jednostka_mikro' ? 'mikro' : family === 'jednostka_op' ? 'op' : 'inna';
}

/** Szuka węzła z nagłówkiem sprawozdania (obsługuje podpis XAdES enveloped i enveloping). */
function findReportRoot(node: unknown, depth = 0): { name: string; node: Node } | null {
  if (!node || typeof node !== 'object' || depth > 8) return null;
  for (const [k, v] of Object.entries(node as Node)) {
    if (k.startsWith('@') || k === '#text') continue;
    if (v && typeof v === 'object' && 'Naglowek' in (v as Node) && (partKey(v as Node, 'Bilans', 'RZiS') || Object.keys(v as Node).some(isSectorPart))) {
      return { name: k, node: v as Node };
    }
  }
  for (const v of Object.values(node as Node)) {
    const r = findReportRoot(v, depth + 1);
    if (r) return r;
  }
  return null;
}

/** W podpisie enveloping (ds:Object) dokument bywa zakodowany base64. */
function tryDecodeEnveloped(doc: unknown): unknown {
  const obj = (doc as Node)?.['Signature'] as Node | undefined;
  const payload = obj?.['Object'];
  const b64 = text(payload);
  if (b64 && /^[A-Za-z0-9+/=\s]+$/.test(b64) && b64.length > 100) {
    const decoded = Buffer.from(b64, 'base64').toString('utf8');
    if (decoded.includes('Naglowek')) return xml.parse(decoded);
  }
  return null;
}

const isSectorPart = (key: string) => /^(Bilans|RZiS|RachunekZyskowIStrat|OgolnyRachunekZyskowIStrat|TechnicznyRachunek)/i.test(key);

function familyOf(rootName: string, schemaCode: string): SchemaFamily {
  const s = `${rootName} ${schemaCode}`;
  if (/Skonsolidowan/i.test(s)) return 'consolidated';
  if (/JednostkaInna/i.test(s)) return 'jednostka_inna';
  if (/JednostkaMala/i.test(s)) return 'jednostka_mala';
  if (/JednostkaMikro/i.test(s)) return 'jednostka_mikro';
  if (/JednostkaOp/i.test(s)) return 'jednostka_op';
  if (/Bank|SKOK/i.test(s)) return 'bank';
  if (/Ubezpiecze/i.test(s)) return 'insurance';
  if (/ASI|DomMaklerski/i.test(s)) return 'investment_fund';
  return 'other';
}

/** Zbiera wszystkie dziesięciocyfrowe wartości z sekcji P_1 (NIP/KRS w różnych wersjach schematu). */
function identifiersFrom(p1: unknown): { krs: string | null; nip: string | null; pkd: string | null; name: string | null } {
  const found: string[] = [];
  let pkd: string | null = null;
  let name: string | null = null;
  const walk = (n: unknown, key = '') => {
    if (n === null || n === undefined) return;
    if (typeof n !== 'object') {
      const s = String(n).trim();
      if (key === 'KodPKD') pkd = s;
      else if (key === 'NazwaFirmy') name = s;
      else if (/^\d{10}$/.test(s.replace(/[-\s]/g, ''))) found.push(s.replace(/[-\s]/g, ''));
      return;
    }
    if (Array.isArray(n)) { walk(n[0], key); return; }
    for (const [k, v] of Object.entries(n as Node)) if (!k.startsWith('@')) walk(v, k === '#text' ? key : k);
  };
  walk(p1);
  // numer KRS z sumą kontrolną pasującą do NIP nie jest NIP-em: NIP nie zaczyna się od 00
  const nip = found.find((f) => !f.startsWith('00') && isValidNip(f)) ?? null;
  const krsRaw = found.find((f) => f !== nip && f.startsWith('00')) ?? null;
  return { krs: krsRaw ? normalizeKrs(krsRaw) : null, nip, pkd, name };
}

export function parseFinancialStatement(xmlText: string): ParsedStatement {
  const warnings: string[] = [];
  let doc: unknown = xml.parse(xmlText);
  let root = findReportRoot(doc);
  if (!root) {
    const decoded = tryDecodeEnveloped(doc);
    if (decoded) root = findReportRoot(decoded);
  }
  if (!root) throw new Error('Nie rozpoznano struktury e-sprawozdania (brak Naglowek/Bilans)');

  const head = root.node['Naglowek'] as Node;
  const kod = head['KodSprawozdania'];
  const schemaCode = (text(kod) ?? root.name).replace(/^SprFin/, '');
  const schemaVersion = (kod && typeof kod === 'object' ? String((kod as Node)['@wersjaSchemy'] ?? '') : '') || null;
  const system = text((kod as Node | undefined)?.['@kodSystemowy']) ?? schemaCode;
  const form = /^(SF[A-Z]+)(Z|T)\s*\(2\)$/.exec(system);
  const sector = form && sectorForms.get(form[1]!);
  const amountsUnit: 1 | 1000 = sector ? (form?.[2] === 'T' ? 1000 : 1) : /WTysiacach/i.test(schemaCode) ? 1000 : 1;
  const schemaFamily = sector || familyOf(root.name, schemaCode);
  if (!sector && ['bank', 'insurance', 'investment_fund', 'other'].includes(schemaFamily)) throw new Error('Nie obsługujemy tego typu lub wersji sprawozdania finansowego');
  const periodStart = text(head['OkresOd']);
  const periodEnd = text(head['OkresDo']);
  if (!periodStart || !periodEnd) throw new Error('Brak OkresOd/OkresDo w nagłówku');

  const introKey = Object.keys(root.node).find((k) => k.startsWith('WprowadzenieDoSprawozdaniaFinansowego') || k.startsWith('InformacjeOgolne') || (sector && k.startsWith('Wprowadzenie')));
  const intro = introKey ? root.node[introKey] as Node | undefined : undefined;
  const ids = identifiersFrom(intro?.['P_1']);
  if (!ids.krs && !ids.nip) warnings.push('Nie znaleziono KRS ani NIP we wprowadzeniu (P_1)');

  const lines = new Map<string, ParsedLine>();
  let plVariant: ParsedStatement['plVariant'] = null;
  let cfMethod: ParsedStatement['cfMethod'] = null;

  const details: DetailLine[] = [];
  const amount = (v: unknown) => { const n = toNumber(v); return n === null ? null : round2(n * amountsUnit); };
  if (sector) {
    // Odrębne przestrzenie kodów. Nie wolno stosować map BS/PL z załącznika 1.
    const visit = (value: unknown, path: string, depth: number) => {
      if (depth > 32) throw new Error('Zbyt głęboka struktura pozycji');
      for (const [i, node] of asList(value).entries()) {
        const code = i ? path + '[' + (i + 1) + ']' : path;
        if ('KwotaA' in node || 'KwotaB' in node) {
          lines.set(code, { code, current: amount(node['KwotaA']), prior: amount(node['KwotaB']) });
        }
        for (const [key, child] of Object.entries(node)) {
          if (/^(@|#|Kwota|Signature|PozycjaUszczegolawiajaca)/.test(key)) continue;
          visit(child, code + '.' + key, depth + 1);
        }
      }
    };
    for (const [key, value] of Object.entries(root.node)) {
      if (isSectorPart(key)) visit(value, (/^Bilans/i.test(key) ? 'SECTOR.BS.' : 'SECTOR.PL.') + key, 0);
    }
    if (!lines.size) throw new Error('Brak rozpoznanych kwot bilansu i rachunku wyników');
    for (const [prefix, label] of [['SECTOR.BS.', 'bilansu'], ['SECTOR.PL.', 'rachunku wyników']] as const) {
      if (![...lines.keys()].some(k => k.startsWith(prefix))) warnings.push('Nie rozpoznano ' + label);
    }
    warnings.push('Układ sektorowy. Pokazujemy kody XML i kwoty. Wskaźniki dla przedsiębiorstw, w tym marża EBITDA, nie mają tu zastosowania.');
    return {
      schemaCode, schemaVersion, schemaFamily, amountsUnit, isConsolidated: false,
      periodStart, periodEnd, preparedAt: text(head['DataSporzadzenia']),
      companyName: ids.name, krs: ids.krs, nip: ids.nip, pkd: ids.pkd,
      plVariant, cfMethod, lines: [...lines.values()], details, warnings,
      layout: { bs: 'inna', pl: 'inna' }, // wyłącznie dla zgodności typu, brak kodów BS.* i PL.*
      notes: { goingConcern: null, concernThreat: null, concernText: null, policies: [], texts: [], attachments: [], tax: [] },
    };
  }
  const addDetails = (v: unknown, parent: string, depth: number) => {
    for (const d of asList(v)) {
      const sums = d['KwotyPozycji'] as Node | undefined;
      const label = text(d['NazwaPozycji']);
      if (sums && label) details.push({ parent, depth, label, current: amount(sums['KwotaA']), prior: amount(sums['KwotaB']) });
      addDetails(d['Podpozycja'], parent, depth + 1);
    }
  };
  const collect = (node: unknown, prefix: string | null, parent: string) => {
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node as Node)) {
      if (k.startsWith('@') || k === '#text' || k.startsWith('Kwota')) continue;
      if (k.startsWith('PozycjaUszczegolawiajaca')) { if (prefix) addDetails(v, parent, 0); continue; }
      const st = STATEMENT_PREFIX[k];
      const p = st ? st.prefix : prefix;
      if (st?.variant) plVariant = st.variant;
      if (st?.cf) cfMethod = st.cf;
      const code = p && !st ? `${p}.${k}` : parent;
      if (v && typeof v === 'object' && p && !st) {
        const n = v as Node;
        if ('KwotaA' in n || 'KwotaB' in n) {
          // element główny sprawozdania (np. Aktywa) ma kod = prefiks + nazwa
          if (lines.has(code)) warnings.push(`Powtórzona pozycja ${code}`);
          lines.set(code, { code, current: amount(n['KwotaA']), prior: amount(n['KwotaB']) });
        }
      }
      collect(v, p, code);
    }
  };
  const part = (name: string) => partKey(root!.node, name);
  const bsKey = part('Bilans'), plKey = part('RZiS');
  const layout = { bs: layoutOf(bsKey, schemaFamily), pl: layoutOf(plKey, schemaFamily) };
  if (bsKey) collect(root.node[bsKey], 'BS', 'BS');
  if (plKey) {
    const flat = layout.pl === 'mikro' ? 'PL.MIKRO' : layout.pl === 'op' ? 'PL.OP' : null;
    if (flat) plVariant = layout.pl === 'mikro' ? 'comparative' : 'calculation';
    collect(root.node[plKey], flat, flat ?? 'PL');
  }
  const cfKey = part('RachPrzeplywow'), eqKey = part('ZestZmianWKapitale');
  if (cfKey) collect(root.node[cfKey], null, 'CF');
  if (eqKey) collect(root.node[eqKey], 'EQ', 'EQ');

  if (lines.size === 0) warnings.push('Sprawozdanie nie zawiera żadnych kwot');
  if (!plVariant) warnings.push('Nie rozpoznano wariantu RZiS');

  return {
    schemaCode, schemaVersion, schemaFamily, amountsUnit,
    isConsolidated: schemaFamily === 'consolidated',
    periodStart, periodEnd,
    preparedAt: text(head['DataSporzadzenia']),
    companyName: ids.name, krs: ids.krs, nip: ids.nip, pkd: ids.pkd,
    plVariant, cfMethod,
    lines: [...lines.values()],
    layout, details,
    notes: readNotes(root.node, intro, introKey ? layoutOf(introKey, schemaFamily) : layout.bs, amount),
    warnings,
  };
}

const asList = (v: unknown): Node[] => (Array.isArray(v) ? v : [v]).filter((x): x is Node => !!x && typeof x === 'object');
const texts = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).map(text).filter((x): x is string => !!x);

/** Pola wprowadzenia: [kontynuacja działalności, zasady rachunkowości] w każdym wzorze. */
const INTRO: Record<Layout, [string, string]> = { inna: ['P_5', 'P_7'], mala: ['P_5', 'P_6'], mikro: ['P_5', 'P_6'], op: ['P_4', 'P_5'], skon: ['P_9', 'P_11'] };
const POLICY = ['Wycena aktywów i pasywów, amortyzacja', 'Ustalanie wyniku finansowego', 'Sposób sporządzenia sprawozdania', 'Pozostałe zasady'];
const POLICY_SKON = ['Zasady rachunkowości grupy', 'Grupowanie operacji gospodarczych', 'Wycena aktywów i pasywów', 'Amortyzacja', 'Ustalanie wyniku finansowego', 'Sprawozdania jednostkowe', 'Pozostałe zasady'];
const TAX = ['Zysk (strata) brutto', 'Przychody zwolnione z opodatkowania', 'Przychody niepodlegające opodatkowaniu w tym roku', 'Przychody opodatkowane w tym roku, ujęte w księgach lat ubiegłych', 'Koszty niebędące kosztami podatkowymi (różnice trwałe)', 'Koszty nieuznawane za podatkowe w tym roku', 'Koszty podatkowe tego roku, ujęte w księgach lat ubiegłych', 'Strata z lat ubiegłych', 'Inne zmiany podstawy opodatkowania', 'Podstawa opodatkowania', 'Podatek dochodowy'];

function readNotes(root: Node, intro: Node | undefined, layout: Layout, amount: (v: unknown) => number | null): StatementNotes {
  const flag = (v: unknown) => { const t = text(v); return t === 'true' || t === '1' ? true : t === 'false' || t === '0' ? false : null; };
  const [concernKey, policyKey] = INTRO[layout];
  const blocks = asList(intro?.[concernKey]);
  const flags = (suffix: string) => blocks.map((b) => flag(b[`${concernKey}${suffix}`])).filter((x): x is boolean => x !== null);
  const going = flags('A'), noThreat = flags('B');
  const policies = asList(intro?.[policyKey]).flatMap((p) => (layout === 'skon' ? POLICY_SKON : POLICY).flatMap((title, i) => {
    const t = texts(p[`${policyKey}${String.fromCharCode(65 + i)}`]);
    return t.length ? [{ title, text: t.join('\n\n') }] : [];
  }));

  const attachments: Attachment[] = [], notes: string[] = [], tax: TaxLine[] = [];
  const both = (v: unknown, pick: (x: unknown) => unknown): [number | null, number | null] => { const n = (v ?? {}) as Node; return [amount(pick(n['RB'])), amount(pick(n['RP']))]; };
  // kwota łączna: bezpośrednio w RB/RP, w RB.KwotaA albo (z podstawą prawną) w RB.Kwota.KwotaA
  const total = (x: unknown): unknown => { if (!x || typeof x !== 'object') return x; const n = x as Node; return n['Kwota'] ? total(n['Kwota']) : n['KwotaA'] ?? n; };
  const walk = (v: unknown) => {
    for (const n of asList(v)) for (const [k, x] of Object.entries(n)) {
      if (k === 'InformacjaDodatkowaDotyczacaPodatkuDochodowego') {
        for (const t of asList(x)) TAX.forEach((label, i) => {
          const node = t[`P_ID_${i + 1}`] as Node | undefined;
          if (!node || typeof node !== 'object') return;
          const [current, prior] = both(node['Kwota'] ?? node, total);
          if (current !== null || prior !== null) tax.push({ key: `P_ID_${i + 1}`, depth: 0, label, current, prior });
          for (const u of asList(node['PozycjaUzytkownika'])) {
            const name = text(u['NazwaPozycji']), [c, p] = both(u['Kwoty'], total);
            if (name && (c !== null || p !== null)) tax.push({ key: `P_ID_${i + 1}`, depth: 1, label: name, current: c, prior: p });
          }
        });
      } else {
        for (const item of asList(x)) {
          const description = text(item['Opis']);
          const files = asList(item['Plik']).filter((f) => text(f['Zawartosc']));
          for (const f of files) attachments.push({ name: text(f['Nazwa']) ?? 'zalacznik', description, base64: text(f['Zawartosc'])! });
          if (description && !files.length) notes.push(description);
        }
      }
    }
  };
  for (const [k, v] of Object.entries(root)) if (/^(DodatkoweInformacje|InformacjaDodatkowa|InformacjeUzupelniajace)/.test(k)) walk(v);

  return {
    goingConcern: going.length ? going.every(Boolean) : null,
    concernThreat: noThreat.length ? noThreat.some((x) => !x) : null,
    concernText: blocks.flatMap((b) => texts(b[`${concernKey}C`])).join('\n\n') || null,
    policies, texts: notes, attachments, tax,
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
