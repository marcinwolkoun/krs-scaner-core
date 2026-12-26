/**
 * Strumieniowy odczyt dużego XLSX (lista projektów 2014–2020, dziesiątki MB po kompresji, setki MB XML):
 * arkusz i sharedStrings rozpakowujemy strumieniem i dzielimy na elementy <si> / <row> bez budowania drzewa XML.
 * Wiersze oddajemy jako tablice tekstów z zachowaniem kolumn (atrybut r komórki).
 */
import { Readable } from 'node:stream';
import { createInflateRaw } from 'node:zlib';

interface Entry { name: string; method: number; start: number; size: number }

export function zipEntries(buf: Buffer): Entry[] {
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error('ZIP: brak katalogu');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out: Entry[] = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('ZIP: uszkodzony katalog');
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    out.push({ name, method, size, start: off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** Rozpakowany tekst wpisu, kawałkami (UTF-8 składany poprawnie przez setEncoding). */
export function entryText(buf: Buffer, e: Entry): AsyncIterable<string> {
  const raw = Readable.from([buf.subarray(e.start, e.start + e.size)]);
  const s = e.method === 0 ? raw : raw.pipe(createInflateRaw());
  s.setEncoding('utf8');
  return s as AsyncIterable<string>;
}

/** Kolejne elementy <tag …>…</tag> (oraz puste <tag/>) ze strumienia tekstu. */
async function* elements(chunks: AsyncIterable<string>, tag: string): AsyncGenerator<string> {
  const close = `</${tag}>`;
  const openRe = new RegExp(`<${tag}[\\s>/]`);
  let buf = '';
  for await (const chunk of chunks) {
    buf += chunk;
    for (;;) {
      const m = openRe.exec(buf);
      if (!m) { buf = buf.slice(Math.max(0, buf.length - tag.length - 2)); break; }
      const gt = buf.indexOf('>', m.index);
      if (gt < 0) { buf = buf.slice(m.index); break; }
      if (buf[gt - 1] === '/') { yield buf.slice(m.index, gt + 1); buf = buf.slice(gt + 1); continue; }
      const end = buf.indexOf(close, gt);
      if (end < 0) { buf = buf.slice(m.index); break; }
      yield buf.slice(m.index, end + close.length);
      buf = buf.slice(end + close.length);
    }
  }
}

const unescape = (s: string) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
  .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&amp;/g, '&');

/** Tekst ze wszystkich <t> w elemencie (pomija fonetyczne <rPh>). */
const texts = (xml: string) => {
  let out = '';
  for (const m of xml.replace(/<rPh[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) out += m[1];
  return unescape(out);
};

function colIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? 'A';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** Wiersze pierwszego arkusza (wg workbook.xml) dużego pliku XLSX. */
export async function* xlsxRows(buf: Buffer): AsyncGenerator<string[]> {
  const entries = zipEntries(buf);
  const byName = new Map(entries.map((e) => [e.name, e]));
  const strings: string[] = [];
  const ss = byName.get('xl/sharedStrings.xml');
  if (ss) for await (const si of elements(entryText(buf, ss), 'si')) strings.push(texts(si));
  let sheetPath = 'xl/worksheets/sheet1.xml';
  const wb = byName.get('xl/workbook.xml'), rels = byName.get('xl/_rels/workbook.xml.rels');
  if (wb && rels) {
    let wbXml = '', relXml = '';
    for await (const c of entryText(buf, wb)) wbXml += c;
    for await (const c of entryText(buf, rels)) relXml += c;
    const rid = /<sheet\b[^>]*\br:id="([^"]+)"/.exec(wbXml)?.[1];
    const target = rid ? new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*Target="([^"]+)"|<Relationship\\b[^>]*Target="([^"]+)"[^>]*Id="${rid}"`).exec(relXml) : null;
    const t = target?.[1] ?? target?.[2];
    if (t) sheetPath = t.replace(/^\/?(xl\/)?/, 'xl/');
  }
  const sheet = byName.get(sheetPath);
  if (!sheet) throw new Error(`XLSX: brak arkusza ${sheetPath}`);
  for await (const row of elements(entryText(buf, sheet), 'row')) {
    const out: string[] = [];
    for (const m of row.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = m[1] ?? '', body = m[2] ?? '';
      const ref = /\br="([A-Z]+)\d*"/.exec(attrs)?.[1] ?? '';
      const t = /\bt="([^"]+)"/.exec(attrs)?.[1];
      let v = unescape(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? '');
      if (t === 's') v = strings[Number(v)] ?? '';
      else if (t === 'inlineStr') v = texts(body);
      out[ref ? colIndex(ref) : out.length] = v;
    }
    yield Array.from(out, (v) => v ?? '');
  }
}
