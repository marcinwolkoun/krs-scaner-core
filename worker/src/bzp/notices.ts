/**
 * Ogłoszenia o wyniku postępowania z Biuletynu Zamówień Publicznych: czyste funkcje, bez sieci.
 * API daje listę wykonawców (po jednym na część zamówienia; przy unieważnionej części pola puste),
 * a wartości umów i informację o konsorcjum tylko w treści HTML ogłoszenia (pkt 7.1 i 8.2).
 */
export interface BzpNotice {
  objectId: string;
  publicationDate: string;
  orderObject: string | null;
  cpvCode: string | null;
  organizationName: string | null;
  organizationCity: string | null;
  htmlBody: string | null;
  contractors: { contractorName: string | null; contractorNationalId: string | null }[] | null;
}

export interface BzpWinner { name: string; nip: string | null; regon: string | null; company: boolean }
export interface BzpAward {
  objectId: string; published: string; title: string; buyer: string | null; buyerCity: string | null; cpv: string | null;
  winners: BzpWinner[]; consortium: boolean; value: number | null;
}

const NIP_W = [6, 5, 7, 2, 3, 4, 5, 6, 7];
const REGON_W = [8, 9, 2, 3, 4, 5, 6, 7];
const checksum = (s: string, w: number[]) => (w.reduce((a, x, i) => a + x * Number(s[i]), 0) % 11);

/** Zamawiający wpisują numer różnie: "PL 813-02-68-082", "NIP: …", "REGON 052003593", czasem oba naraz. */
export function nationalIds(raw: string | null | undefined): { nip: string | null; regon: string | null } {
  // cyfry rozdzielone pojedynczą spacją lub kreską to jeden numer; dopuszczamy też dwa numery jeden po drugim
  const text = raw ?? '';
  let nip: string | null = null; let regon: string | null = null;
  for (const run of text.match(/\d(?:[\s\-–]?\d)*/g) ?? []) {
    const d = run.replace(/\D/g, '');
    for (const part of d.length === 19 ? [d.slice(0, 10), d.slice(10), d.slice(0, 9), d.slice(9)] : [d]) {
      if (part.length === 10 && !nip && !/^0+$/.test(part) && checksum(part, NIP_W) === Number(part[9])) nip = part;
      if (part.length === 9 && !regon && !/^0+$/.test(part) && checksum(part, REGON_W) % 10 === Number(part[8])) regon = part;
    }
  }
  return { nip, regon };
}

/** Nazwa wskazuje podmiot, który nie jest osobą fizyczną. Spółka cywilna to osoby fizyczne, więc odpada. */
export function isCompanyName(name: string): boolean {
  const n = ` ${name.toLowerCase().replace(/[„”"',;()]/g, ' ').replace(/\s+/g, ' ')} `;
  if (/ s\.? ?c\.? | sp(ółka|\.) ?c(ywilna|\.) /.test(n)) return / sp(ółka|\.)? ?z ?\.?o/.test(n);
  return /(spółk[aąi]|sp\.?) ?z ?\.? ?(o ?\.|ograniczon|o ?o)|(spółk[aąi]|sp\.) ?(akcyjn|komandytow|jawn|partnersk)|prosta spółka|towarzystwo (ubezpieczeń|budownictwa)|bank spółdzielczy| s\.? ?a\.? | sp\.? ?[kj]\.? | p\.? ?s\.? ?a\.? |fundacja|stowarzyszenie|spółdzielni/.test(n);
}

const ENT: Record<string, string> = { nbsp: ' ', amp: '&', quot: '"', oacute: 'ó', Oacute: 'Ó', lt: '<', gt: '>' };
export function plainText(html: string): string {
  return html.replace(/<[^>]+>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => (e[0] === '#' ? String.fromCodePoint(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e] ?? m))
    .replace(/\s+/g, ' ');
}

/** Suma pkt 8.2 ze wszystkich części; null, gdy brakuje kwoty choć w jednej albo waluta jest inna niż PLN. */
export function contractValue(text: string): number | null {
  const parts = [...text.matchAll(/8\.2\.\) Wartość umowy[^:]*:\s*([^:]{0,60})/g)].map((m) => m[1]!);
  if (!parts.length) return null;
  let sum = 0;
  for (const p of parts) {
    const m = /^([\d\s]+(?:[.,]\d{1,2})?)\s*PLN/.exec(p);
    if (!m) return null;
    sum += Number(m[1]!.replace(/\s/g, '').replace(',', '.'));
  }
  return sum > 0 ? Math.round(sum * 100) / 100 : null;
}

const clip = (s: string | null, n: number) => { const t = (s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** null = ogłoszenie bez wykonawcy (postępowanie unieważnione w całości). */
export function toAward(n: BzpNotice): BzpAward | null {
  const seen = new Map<string, BzpWinner>();
  for (const c of n.contractors ?? []) {
    const name = (c.contractorName ?? '').trim();
    if (!name && !c.contractorNationalId) continue;
    const ids = nationalIds(c.contractorNationalId);
    const key = ids.nip ?? ids.regon ?? name.toLowerCase();
    if (!seen.has(key)) seen.set(key, { name, ...ids, company: isCompanyName(name) });
  }
  if (!seen.size) return null;
  const winners = [...seen.values()];
  const text = plainText(n.htmlBody ?? '');
  const consortium = /7\.1\.\)[^:]*wspólnie ubiegającym się o udzielenie zamówienia:\s*Tak/.test(text);
  return {
    objectId: n.objectId, published: n.publicationDate.slice(0, 10), title: clip(n.orderObject, 300) || 'Zamówienie publiczne',
    buyer: clip(n.organizationName, 160) || null, buyerCity: clip(n.organizationCity, 60) || null,
    cpv: /\d{8}/.exec(n.cpvCode ?? '')?.[0] ?? null,
    winners, consortium, value: winners.length === 1 && !consortium ? contractValue(text) : null,
  };
}
