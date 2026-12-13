/**
 * GUS REGON, usługa BIR1.1 (SOAP 1.2 + WS-Addressing).
 *   produkcja: https://wyszukiwarkaregon.stat.gov.pl/wsBIR/UslugaBIRzewnPubl.svc (klucz na wniosek do GUS, bezpłatny)
 *   test:      https://wyszukiwarkaregontest.stat.gov.pl/wsBIR/UslugaBIRzewnPubl.svc (publiczny klucz testowy GUS)
 * Kroki: Zaloguj(klucz) -> sid; DaneSzukajPodmioty(NIP/KRS/REGON); DanePobierzPelnyRaport(REGON, raport).
 * Odpowiedź bywa owinięta w MIME (MTOM): wycinamy kopertę SOAP, a wynik jest XML-em zakodowanym jako tekst.
 *
 * Dane z BIR wzbogacają kartę: PKD z GUS (także dodatkowe), TERYT, adres www, e-mail, telefon.
 * Stan: protokół wg dokumentacji GUS, parsery przetestowane na odpowiedziach w formacie BIR;
 * na żywo wymaga klucza i dopuszczenia hosta w sieci środowiska.
 */
import { XMLParser } from 'fast-xml-parser';
import { USER_AGENT } from '../core/http.js';

export const BIR_PROD = 'https://wyszukiwarkaregon.stat.gov.pl/wsBIR/UslugaBIRzewnPubl.svc';
export const BIR_TEST = 'https://wyszukiwarkaregontest.stat.gov.pl/wsBIR/UslugaBIRzewnPubl.svc';
const NS = 'http://CIS/BIR/PUBL/2014/07';
const ACTION = (op: string) => `http://CIS/BIR/PUBL/2014/07/IUslugaBIRzewnPubl/${op}`;
const xml = new XMLParser({ removeNSPrefix: true, parseTagValue: false, trimValues: true });

const esc = (s: string) => s.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`);

export function envelope(url: string, op: string, body: string): string {
  return `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope" xmlns:ns="${NS}" xmlns:dat="${NS}/DataContract">`
    + `<soap:Header xmlns:wsa="http://www.w3.org/2005/08/addressing"><wsa:To>${url}</wsa:To><wsa:Action>${ACTION(op)}</wsa:Action></soap:Header>`
    + `<soap:Body>${body}</soap:Body></soap:Envelope>`;
}

/** Wyciąga tekst wyniku <{op}Result> z odpowiedzi (także MTOM/multipart). */
export function resultOf(response: string, op: string): string {
  const env = response.match(/<(\w+:)?Envelope[\s\S]*<\/(\w+:)?Envelope>/)?.[0];
  if (!env) throw new Error(`BIR ${op}: brak koperty SOAP w odpowiedzi`);
  const doc = xml.parse(env) as Record<string, any>;
  const fault = doc?.Envelope?.Body?.Fault;
  if (fault) throw new Error(`BIR ${op}: SOAP Fault ${JSON.stringify(fault).slice(0, 200)}`);
  const r = doc?.Envelope?.Body?.[`${op}Response`]?.[`${op}Result`];
  return typeof r === 'string' ? r : r?.['#text'] ?? '';
}

export type BirRow = Record<string, string>;

/** Wynik danych to XML "<root><dane>...</dane>...</root>"; zwraca wiersze. Kod błędu 4 = brak danych. */
export function rowsOf(resultXml: string): BirRow[] {
  if (!resultXml.trim()) return [];
  const doc = xml.parse(resultXml) as { root?: { dane?: BirRow | BirRow[] } };
  const dane = doc.root?.dane;
  const rows = dane === undefined ? [] : Array.isArray(dane) ? dane : [dane];
  const err = rows.find((r) => r.ErrorCode);
  if (err) {
    if (err.ErrorCode === '4') return [];
    throw new Error(`BIR błąd ${err.ErrorCode}: ${err.ErrorMessagePl ?? err.ErrorMessageEn ?? ''}`);
  }
  return rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, String(v ?? '').trim()])));
}

export interface BirCompany {
  regon: string; nip: string | null; krs: string | null; name: string;
  startedAt: string | null; endedAt: string | null;
  legalForm: string | null; specialForm: string | null;
  address: { voivodeship: string | null; county: string | null; municipality: string | null; city: string | null; postalCode: string | null; street: string | null; buildingNo: string | null; unitNo: string | null; teryt: string | null };
  email: string | null; website: string | null; phone: string | null;
  pkd: { code: string; name: string; primary: boolean }[];
}

const v = (r: BirRow, k: string) => (r[k] && r[k] !== '' ? r[k]! : null);
const pc = (s: string | null) => (s && /^\d{5}$/.test(s) ? `${s.slice(0, 2)}-${s.slice(2)}` : s);
/** '6201Z' -> '62.01.Z' */
export const pkdDotted = (c: string) => (/^\d{4}[A-Z]$/.test(c) ? `${c.slice(0, 2)}.${c.slice(2, 4)}.${c[4]}` : c);

export function mapLegalPerson(main: BirRow, pkdRows: BirRow[]): BirCompany {
  const p = 'praw_';
  const site = v(main, `${p}adresStronyinternetowej`);
  return {
    regon: (v(main, `${p}regon9`) ?? v(main, `${p}regon14`) ?? '').slice(0, 9),
    nip: v(main, `${p}nip`), krs: v(main, `${p}numerWRejestrzeEwidencji`)?.padStart(10, '0') ?? null,
    name: v(main, `${p}nazwa`) ?? '',
    startedAt: v(main, `${p}dataRozpoczeciaDzialalnosci`), endedAt: v(main, `${p}dataZakonczeniaDzialalnosci`),
    legalForm: v(main, `${p}podstawowaFormaPrawna_Nazwa`), specialForm: v(main, `${p}szczegolnaFormaPrawna_Nazwa`),
    address: {
      voivodeship: v(main, `${p}adSiedzWojewodztwo_Nazwa`), county: v(main, `${p}adSiedzPowiat_Nazwa`),
      municipality: v(main, `${p}adSiedzGmina_Nazwa`), city: v(main, `${p}adSiedzMiejscowosc_Nazwa`),
      postalCode: pc(v(main, `${p}adSiedzKodPocztowy`)), street: v(main, `${p}adSiedzUlica_Nazwa`),
      buildingNo: v(main, `${p}adSiedzNumerNieruchomosci`), unitNo: v(main, `${p}adSiedzNumerLokalu`),
      teryt: [v(main, `${p}adSiedzWojewodztwo_Symbol`), v(main, `${p}adSiedzPowiat_Symbol`), v(main, `${p}adSiedzGmina_Symbol`)].every(Boolean)
        ? `${main[`${p}adSiedzWojewodztwo_Symbol`]}${main[`${p}adSiedzPowiat_Symbol`]}${main[`${p}adSiedzGmina_Symbol`]}` : null,
    },
    email: v(main, `${p}adresEmail`)?.toLowerCase() ?? null,
    website: site ? (/^https?:\/\//i.test(site) ? site : `https://${site}`).toLowerCase() : null,
    phone: v(main, `${p}numerTelefonu`),
    pkd: pkdRows.filter((r) => r[`${p}pkdKod`]).map((r) => ({
      code: pkdDotted(r[`${p}pkdKod`]!), name: r[`${p}pkdNazwa`] ?? '', primary: r[`${p}pkdPrzewazajace`] === '1',
    })),
  };
}

export class BirClient {
  private sid: string | null = null;
  constructor(private key: string, private url = BIR_PROD, private fetchImpl: typeof fetch = fetch) {}

  private async call(op: string, body: string): Promise<string> {
    const res = await this.fetchImpl(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/soap+xml; charset=utf-8', 'user-agent': USER_AGENT, ...(this.sid ? { sid: this.sid } : {}) },
      body: envelope(this.url, op, body),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`BIR ${op}: HTTP ${res.status}`);
    return resultOf(text, op);
  }

  async login() {
    this.sid = (await this.call('Zaloguj', `<ns:Zaloguj><ns:pKluczUzytkownika>${esc(this.key)}</ns:pKluczUzytkownika></ns:Zaloguj>`)) || null;
    if (!this.sid) throw new Error('BIR: logowanie nieudane (zły klucz?)');
  }

  async search(by: { nip?: string; krs?: string; regon?: string }): Promise<BirRow[]> {
    if (!this.sid) await this.login();
    const p = by.nip ? `<dat:Nip>${esc(by.nip)}</dat:Nip>` : by.krs ? `<dat:Krs>${esc(by.krs)}</dat:Krs>` : `<dat:Regon>${esc(by.regon ?? '')}</dat:Regon>`;
    return rowsOf(await this.call('DaneSzukajPodmioty', `<ns:DaneSzukajPodmioty><ns:pParametryWyszukiwania>${p}</ns:pParametryWyszukiwania></ns:DaneSzukajPodmioty>`));
  }

  async report(regon: string, name: string): Promise<BirRow[]> {
    if (!this.sid) await this.login();
    return rowsOf(await this.call('DanePobierzPelnyRaport',
      `<ns:DanePobierzPelnyRaport><ns:pRegon>${esc(regon)}</ns:pRegon><ns:pNazwaRaportu>${esc(name)}</ns:pNazwaRaportu></ns:DanePobierzPelnyRaport>`));
  }

  /** Osoba prawna (spółka) po NIP/KRS/REGON: raport główny + PKD. */
  async legalPerson(by: { nip?: string; krs?: string; regon?: string }): Promise<BirCompany | null> {
    const hit = (await this.search(by)).find((r) => r.Typ === 'P') ?? null;
    if (!hit?.Regon) return null;
    const [main] = await this.report(hit.Regon, 'BIR11OsPrawna');
    if (!main) return null;
    return mapLegalPerson(main, await this.report(hit.Regon, 'BIR11OsPrawnaPkd'));
  }

  async logout() {
    if (this.sid) await this.call('Wyloguj', `<ns:Wyloguj><ns:pIdentyfikatorSesji>${esc(this.sid)}</ns:pIdentyfikatorSesji></ns:Wyloguj>`).catch(() => undefined);
    this.sid = null;
  }
}
