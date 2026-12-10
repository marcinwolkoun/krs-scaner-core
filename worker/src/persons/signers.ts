/**
 * Osoby podpisujące e-sprawozdanie (XAdES). Sprawozdanie podpisują członkowie
 * zarządu (i osoba prowadząca księgi), więc podpisy dają pełne imiona i nazwiska
 * osób, które API KRS anonimizuje.
 *
 * Obsługiwane podpisy:
 *  - kwalifikowany i osobisty (e-dowód): certyfikat X.509, pola GN, SN, CN,
 *    serialNumber = 'PNOPL-<PESEL>' (wg ETSI EN 319 412-1),
 *  - profil zaufany: DaneZPOsobyFizycznej (Imie, Nazwisko, NumerPESEL/PESEL).
 * Certyfikaty wystawców (CA) są pomijane, bo nie mają GN/SN.
 * PESEL zwracamy tylko do wyliczenia HMAC w loaderze; nie wolno go zapisywać.
 */
import { X509Certificate } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import { titleCase } from '../lib/pl.js';

export interface Signer {
  firstName: string;
  secondNames: string | null;
  lastName: string;
  pesel: string | null;
  method: 'certificate' | 'trusted_profile';
  signedAt: string | null;
}

type Node = Record<string, unknown>;

const xml = new XMLParser({ removeNSPrefix: true, ignoreAttributes: true, parseTagValue: false, trimValues: true });

const textOf = (v: unknown): string | null => {
  if (v == null) return null;
  if (typeof v === 'object') return textOf((v as Node)['#text']);
  const s = String(v).trim();
  return s || null;
};
const asArray = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/** Wszystkie węzły o danej nazwie, w dowolnej głębokości. */
function collect(node: unknown, name: string, out: unknown[] = [], depth = 0): unknown[] {
  if (!node || typeof node !== 'object' || depth > 40) return out;
  for (const [k, v] of Object.entries(node as Node)) {
    if (k === name) out.push(...asArray(v));
    else collect(v, name, out, depth + 1);
  }
  return out;
}

/** Pole z tematu certyfikatu, np. 'GN'. Node zwraca linie 'KLUCZ=wartość'. */
function subjectField(subject: string, key: string): string | null {
  for (const line of subject.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0 && line.slice(0, i) === key) return line.slice(i + 1).trim() || null;
  }
  return null;
}

const peselOf = (s: string | null): string | null => {
  const m = s?.match(/(?:PNOPL-)?(\d{11})$/);
  return m ? m[1]! : null;
};

function splitNames(given: string): { first: string; second: string | null } {
  const [first, ...rest] = given.trim().split(/\s+/);
  return { first: first ?? given, second: rest.length ? rest.join(' ') : null };
}

export function signerFromCertificate(b64: string, signedAt: string | null = null): Signer | null {
  let cert: X509Certificate;
  try {
    cert = new X509Certificate(Buffer.from(b64.replace(/\s+/g, ''), 'base64'));
  } catch {
    return null;
  }
  if (cert.ca) return null;
  const s = cert.subject;
  const gn = subjectField(s, 'GN'), sn = subjectField(s, 'SN');
  if (!gn || !sn) return null;
  const { first, second } = splitNames(gn);
  return {
    firstName: titleCase(first), secondNames: second ? titleCase(second) : null, lastName: titleCase(sn),
    pesel: peselOf(subjectField(s, 'serialNumber')), method: 'certificate', signedAt,
  };
}

function signerFromTrustedProfile(n: Node, signedAt: string | null): Signer | null {
  const first = textOf(n['Imie']) ?? textOf(n['PierwszeImie']);
  const last = textOf(n['Nazwisko']);
  if (!first || !last) return null;
  const { first: f, second } = splitNames(first);
  return {
    firstName: titleCase(f), secondNames: second ? titleCase(second) : null, lastName: titleCase(last),
    pesel: peselOf(textOf(n['NumerPESEL']) ?? textOf(n['PESEL'])), method: 'trusted_profile', signedAt,
  };
}

/** Profil zaufany bywa zapisany jako XML zakodowany base64 w ds:Object. */
function decodedObjects(sig: unknown): unknown[] {
  const out: unknown[] = [];
  for (const o of collect(sig, 'Object')) {
    const t = textOf(o);
    if (t && t.length > 40 && /^[A-Za-z0-9+/=\s]+$/.test(t)) {
      const d = Buffer.from(t, 'base64').toString('utf8');
      if (d.includes('DaneZP')) out.push(xml.parse(d));
    }
  }
  return out;
}

const keyOf = (s: Signer) => `${s.firstName}|${s.lastName}|${s.pesel ?? ''}`.toUpperCase();

/** Zwraca podpisujących (bez duplikatów) z pliku XML sprawozdania albo z osobnego pliku podpisu. */
export function extractSigners(xmlText: string): Signer[] {
  const doc = xml.parse(xmlText) as unknown;
  const signatures = collect(doc, 'Signature');
  const found = new Map<string, Signer>();
  for (const sig of signatures) {
    const signedAt = textOf(collect(sig, 'SigningTime')[0]);
    for (const c of collect(sig, 'X509Certificate')) {
      const t = textOf(c);
      const s = t ? signerFromCertificate(t, signedAt) : null;
      if (s && !found.has(keyOf(s))) found.set(keyOf(s), s);
    }
    for (const root of [sig, ...decodedObjects(sig)]) {
      for (const n of collect(root, 'DaneZPOsobyFizycznej')) {
        const s = signerFromTrustedProfile(n as Node, signedAt);
        if (s && !found.has(keyOf(s))) found.set(keyOf(s), s);
      }
    }
  }
  return [...found.values()];
}
