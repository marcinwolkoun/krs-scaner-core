/**
 * Parser e-sprawozdań finansowych (struktury logiczne MF: JednostkaInna,
 * JednostkaMala, JednostkaMikro, SkonsolidowanaJednostkaInna, w złotych
 * lub w tysiącach).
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
  warnings: string[];
}

type Node = Record<string, unknown>;

const xml = new XMLParser({
  removeNSPrefix: true,
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  parseTagValue: false,
  trimValues: true,
  isArray: () => false,
});

const STATEMENT_PREFIX: Record<string, { prefix: string; variant?: 'comparative' | 'calculation'; cf?: 'indirect' | 'direct' }> = {
  Bilans: { prefix: 'BS' },
  BilansJednostkaMikro: { prefix: 'BS' },
  RZiSPor: { prefix: 'PL.POR', variant: 'comparative' },
  RZiSKalk: { prefix: 'PL.KALK', variant: 'calculation' },
  RZiSJednostkaMikro: { prefix: 'PL.MIKRO', variant: 'comparative' },
  PrzeplywyPosr: { prefix: 'CF.POSR', cf: 'indirect' },
  PrzeplywyBezp: { prefix: 'CF.BEZP', cf: 'direct' },
};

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

/** Szuka węzła z nagłówkiem sprawozdania (obsługuje podpis XAdES enveloped i enveloping). */
function findReportRoot(node: unknown, depth = 0): { name: string; node: Node } | null {
  if (!node || typeof node !== 'object' || depth > 8) return null;
  for (const [k, v] of Object.entries(node as Node)) {
    if (k.startsWith('@') || k === '#text') continue;
    if (v && typeof v === 'object' && 'Naglowek' in (v as Node) && ('Bilans' in (v as Node) || 'RZiS' in (v as Node))) {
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
  const amountsUnit: 1 | 1000 = /WTysiacach/i.test(schemaCode) ? 1000 : 1;
  const schemaFamily = familyOf(root.name, schemaCode);
  const periodStart = text(head['OkresOd']);
  const periodEnd = text(head['OkresDo']);
  if (!periodStart || !periodEnd) throw new Error('Brak OkresOd/OkresDo w nagłówku');

  const intro = root.node['WprowadzenieDoSprawozdaniaFinansowego'] as Node | undefined;
  const ids = identifiersFrom(intro?.['P_1']);
  if (!ids.krs && !ids.nip) warnings.push('Nie znaleziono KRS ani NIP we wprowadzeniu (P_1)');

  const lines = new Map<string, ParsedLine>();
  let plVariant: ParsedStatement['plVariant'] = null;
  let cfMethod: ParsedStatement['cfMethod'] = null;

  const collect = (node: unknown, prefix: string | null) => {
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node as Node)) {
      if (k.startsWith('@') || k === '#text' || k === 'KwotaA' || k === 'KwotaB' || k === 'KwotaB1') continue;
      let p = prefix;
      const st = STATEMENT_PREFIX[k];
      if (st) {
        p = st.prefix;
        if (st.variant) plVariant = st.variant;
        if (st.cf) cfMethod = st.cf;
      }
      if (v && typeof v === 'object' && p) {
        const n = v as Node;
        if ('KwotaA' in n || 'KwotaB' in n) {
          // element główny sprawozdania (np. Aktywa) ma kod = prefiks + nazwa
          const code = `${p}.${k}`;
          if (lines.has(code)) warnings.push(`Powtórzona pozycja ${code}`);
          const cur = toNumber(n['KwotaA']);
          const pri = toNumber(n['KwotaB']);
          lines.set(code, {
            code,
            current: cur === null ? null : round2(cur * amountsUnit),
            prior: pri === null ? null : round2(pri * amountsUnit),
          });
        }
      }
      collect(v, p);
    }
  };
  collect(root.node['Bilans'], 'BS');
  collect(root.node['RZiS'], null);
  collect(root.node['RachPrzeplywow'], null);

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
    warnings,
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
