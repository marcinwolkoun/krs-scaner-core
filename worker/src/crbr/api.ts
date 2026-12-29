/**
 * Oficjalne, publiczne API przeglądowe CRBR (Ministerstwo Finansów, SOAP 1.2, specyfikacja 3.0.4 z 9.03.2023):
 * https://www.gov.pl/web/finanse/do-pobrania, sekcja „Opis Api CRBR”.
 * Adres usługi zawiera datę wersji; pod starą datą serwer odpowiada HTTP 500 „Internal Error”.
 */
import { XMLParser } from 'fast-xml-parser';
import { HttpError, USER_AGENT } from '../connectors/core/http.js';

const VERSION = '2022/12/01';
export const CRBR_URL = `https://bramka-crbr.mf.gov.pl:5058/uslugiBiznesowe/uslugiESB/AP/ApiPrzegladoweCRBR/${VERSION}`;

export type Right =
  | { t: 'direct'; c: string; u: string; n: number }
  | { t: 'indirect'; o: string }
  | { t: 'other'; c: string; o?: string };
export interface Beneficiary {
  firstName: string | null; secondNames: string | null; lastName: string; isGroup: boolean;
  pesel: string | null; citizenship: string[]; residence: string | null; rights: Right[];
}
export interface CrbrAnswer {
  found: boolean; reportedOn: string | null; corrected: boolean; disputed: boolean; beneficiaries: Beneficiary[];
  /** opisy kodów słownikowych z odpowiedzi: [rodzaj, kod, opis] */
  dict: [string, string, string][];
}

export function crbrRequest(krs: string): string {
  if (!/^\d{10}$/.test(krs)) throw new Error('Nieprawidłowy numer KRS');
  const op = 'PobierzInformacjeOSpolkachIBeneficjentach';
  return `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope" xmlns:ns="http://www.mf.gov.pl/uslugiBiznesowe/uslugiESB/AP/ApiPrzegladoweCRBR/${VERSION}" xmlns:ns1="http://www.mf.gov.pl/schematy/AP/ApiPrzegladoweCRBR/${VERSION}"><soap:Header/><soap:Body><ns:${op}><${op}Dane><ns1:SzczegolyWniosku><ns1:KRS>${krs}</ns1:KRS></ns1:SzczegolyWniosku></${op}Dane></ns:${op}></soap:Body></soap:Envelope>`;
}

type Node = Record<string, unknown>;
const LISTS = new Set(['SpolkaIBeneficjenci', 'BeneficjentRzeczywisty', 'InformacjaOUdzialach', 'Obywatelstwo', 'InformacjaORozbieznosciach']);
// htmlEntities: serwer zapisuje polskie litery jako encje liczbowe (&#322;)
const parser = new XMLParser({ htmlEntities: true, removeNSPrefix: true, ignoreAttributes: true, parseTagValue: false, isArray: (name) => LISTS.has(name) });
const node = (v: unknown): Node => (v && typeof v === 'object' ? (v as Node) : {});
const list = (v: unknown): Node[] => (Array.isArray(v) ? v.map(node) : []);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ') : null);
/** Pola opisowe wypełnia zgłaszający: usuwamy każdy ciąg 11 cyfr (PESEL) i przycinamy długie teksty. */
const free = (v: unknown): string | null =>
  text(v)?.replace(/\d(?:[ -]?\d){10,}/g, (m) => (m.replace(/\D/g, '').length === 11 ? '[numer]' : m)).slice(0, 400) ?? null;

export function parseCrbr(xml: string): CrbrAnswer {
  const body = node(node(node(parser.parse(xml)).Envelope).Body);
  const data = node(node(body.PobierzInformacjeOSpolkachIBeneficjentachOdpowiedz).PobierzInformacjeOSpolkachIBeneficjentachOdpowiedzDane);
  const status = text(data.Status);
  if (status !== 'IstniejaInformacje' && status !== 'BrakInformacji') throw new Error(`CRBR: nieoczekiwany status ${status ?? 'brak'}`);
  const reports = list(node(data.ListaInformacjiOSpolkachIBeneficjentach).SpolkaIBeneficjenci)
    .sort((a, b) => (text(b.DataPoczatkuPrezentacjiZgloszenia) ?? '').localeCompare(text(a.DataPoczatkuPrezentacjiZgloszenia) ?? ''));
  const r = reports[0];
  const dict = new Map<string, [string, string, string]>();
  const code = (kind: string, v: unknown): string => {
    const c = text(node(v).Kod) ?? '', label = text(node(v).Opis);
    if (c && label) dict.set(`${kind}|${c}`, [kind, c, label]);
    return c;
  };
  if (!r) return { found: false, reportedOn: null, corrected: false, disputed: false, beneficiaries: [], dict: [] };
  const beneficiaries = list(node(r.ListaBeneficjentowRzeczywistych).BeneficjentRzeczywisty).map((b): Beneficiary => {
    const group = text(b.NazwaBeneficjentaGrupowego);
    const rights: Right[] = [];
    for (const u of list(node(b.ListaInformacjiOUdzialach).InformacjaOUdzialach)) {
      if (u.UprawnieniaWlascicielskieBezposrednie) {
        const d = node(u.UprawnieniaWlascicielskieBezposrednie), n = Number(text(d.Ilosc));
        if (Number.isFinite(n)) rights.push({ t: 'direct', c: code('direct', d.UprawnieniaWlascicielskie), u: code('unit', d.JednostkaMiary), n });
      }
      const indirect = free(u.UprawnieniaWlascicielskiePosrednie);
      if (indirect) rights.push({ t: 'indirect', o: indirect });
      if (u.InneUprawnienia) {
        const d = node(u.InneUprawnienia), o = free(d.OpisInnychUprawnien);
        rights.push({ t: 'other', c: code('other', d.RodzajInnychUprawnien), ...(o ? { o } : {}) });
      }
    }
    const trust = free(b.InformacjeOUprawnieniachPrzyslugujacychBeneficjentowiGrupowemuTrust);
    if (trust) rights.push({ t: 'indirect', o: trust });
    return {
      firstName: text(b.PierwszeImie), secondNames: text(b.KolejneImiona)?.replace(/\s*,\s*/g, ' ') ?? null,
      lastName: text(b.Nazwisko) ?? free(group) ?? '—', isGroup: !text(b.Nazwisko),
      pesel: text(b.PESEL), rights,
      citizenship: list(b.Obywatelstwo).map((c) => text(c.Kod)).filter((c): c is string => !!c),
      residence: text(node(b.KrajZamieszkania).Kod),
    };
  });
  return {
    found: true, reportedOn: text(r.DataPoczatkuPrezentacjiZgloszenia)?.slice(0, 10) ?? null, corrected: !!text(r.Skorygowane),
    disputed: !!text(r.Postepowanie) || list(node(r.ListaInformacjiORozbieznosciach).InformacjaORozbieznosciach).length > 0,
    beneficiaries, dict: [...dict.values()],
  };
}

export async function fetchCrbr(krs: string): Promise<CrbrAnswer> {
  let res: Response;
  try {
    res = await fetch(CRBR_URL, {
      method: 'POST', body: crbrRequest(krs), signal: AbortSignal.timeout(30_000),
      headers: { 'Content-Type': 'application/soap+xml;charset=UTF-8', 'User-Agent': USER_AGENT },
    });
  } catch (e) { throw new HttpError('network', `CRBR: ${(e as Error).name}`); }
  if (!res.ok) throw new HttpError(res.status, `CRBR: HTTP ${res.status}`);
  return parseCrbr(await res.text());
}
