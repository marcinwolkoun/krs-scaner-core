/**
 * Minimalny odczyt XLSX (zip + XML) bez dodatkowych bibliotek: nazwy arkuszy i wartości komórek jako tekst.
 * Wystarcza do zestawień naborów MFiPR (kilkadziesiąt KB). Komórki z liczbami zwracamy jako tekst liczby
 * (np. data Excela "46310"), interpretację zostawiamy parserowi naborów.
 */
import { inflateRawSync } from 'node:zlib';
import { XMLParser } from 'fast-xml-parser';

export interface Sheet { name: string; rows: string[][] }

function unzip(buf: Buffer): Map<string, Buffer> {
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('XLSX: brak katalogu zip');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('XLSX: uszkodzony katalog zip');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    const data = buf.subarray(start, start + csize);
    out.set(name, method === 0 ? data : inflateRawSync(data));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', textNodeName: '#t', parseTagValue: false, trimValues: false, isArray: (n) => ['si', 'r', 'row', 'c', 'sheet', 'Relationship'].includes(n) });

type Node = Record<string, unknown> | string | undefined;
const text = (n: Node): string => {
  if (n === undefined || n === null) return '';
  if (typeof n === 'string' || typeof n === 'number') return String(n);
  return text((n as Record<string, Node>)['#t']);
};
/** Tekst elementu <si> albo <is>: zwykły <t> lub fragmenty <r><t>. */
const richText = (si: Record<string, unknown>): string => {
  if (si['t'] !== undefined) return text(si['t'] as Node);
  return ((si['r'] as Record<string, unknown>[] | undefined) ?? []).map((r) => text(r['t'] as Node)).join('');
};

/** "AB12" -> 27 (indeks kolumny od 0). */
function colIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? 'A';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function readXlsx(buf: Buffer): Sheet[] {
  const files = unzip(buf);
  const xml = (name: string) => { const f = files.get(name); return f ? parser.parse(f.toString('utf8')) as Record<string, any> : null; };
  const strings = ((xml('xl/sharedStrings.xml')?.sst?.si ?? []) as Record<string, unknown>[]).map(richText);
  const rels = new Map<string, string>(((xml('xl/_rels/workbook.xml.rels')?.Relationships?.Relationship ?? []) as Record<string, string>[])
    .map((r) => [r['@Id']!, r['@Target']!.replace(/^\/?(xl\/)?/, 'xl/')]));
  const sheets = (xml('xl/workbook.xml')?.workbook?.sheets?.sheet ?? []) as Record<string, string>[];
  return sheets.map((s) => {
    const path = rels.get(s['@r:id']!) ?? '';
    const rows = ((xml(path)?.worksheet?.sheetData?.row ?? []) as Record<string, unknown>[]).map((r) => {
      const out: string[] = [];
      for (const c of (r['c'] as Record<string, unknown>[] | undefined) ?? []) {
        const t = c['@t'] as string | undefined;
        let v = text(c['v'] as Node);
        if (t === 's') v = strings[Number(v)] ?? '';
        else if (t === 'inlineStr') v = richText((c['is'] ?? {}) as Record<string, unknown>);
        out[colIndex(String(c['@r'] ?? ''))] = v;
      }
      return Array.from(out, (v) => v ?? '');
    });
    return { name: s['@name'] ?? '', rows };
  });
}
