/** Odpis aktualny KRS (JSON) -> KrsExtract. Mapper jest tolerancyjny na brakujące sekcje. */
import type { CanonicalPerson, CanonicalRelationship, EntityStatus, KrsExtract, LegalForm, RelationRole } from '../core/canonical.js';
import { detectPkdVersion } from '../../loaders/pkd-dictionary.js';
import { isValidNip, normalizeKrs, normalizeRegon } from '../../lib/identifiers.js';
import { currentProceeding } from './status.js';
import { lastFilings } from './filings.js';
import { proxyKind, safeFunction } from './titles.js';
import { parsePlAmount, parseSharesText, terytOfVoivodeship, titleCase, toIsoDate } from '../../lib/pl.js';

type J = Record<string, any>;
/** Kod pocztowy w formacie 00-000; zagraniczne i nietypowe (dłuższe niż 6 znaków) pomijamy. */
const polishPostalCode = (v: string | null): string | null => {
  if (!v) return null;
  const m = v.replace(/\s+/g, '').match(/^(\d{2})-?(\d{3})$/);
  return m ? `${m[1]}-${m[2]}` : null;
};
const arr = (v: unknown): J[] => (Array.isArray(v) ? v : v ? [v as J] : []);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : typeof v === 'number' ? String(v) : null);

const LEGAL_FORMS: [RegExp, LegalForm][] = [
  [/PROSTA SPÓŁKA AKCYJNA/, 'psa'],
  [/KOMANDYTOWO-AKCYJNA/, 'ska'],
  [/SPÓŁKA AKCYJNA/, 'sa'],
  [/OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ/, 'sp_zoo'],
  [/SPÓŁKA KOMANDYTOWA/, 'sp_k'],
  [/SPÓŁKA JAWNA/, 'sp_j'],
  [/SPÓŁKA PARTNERSKA/, 'sp_p'],
  [/SPÓŁDZIELNIA/, 'cooperative'],
  [/FUNDACJA/, 'foundation'],
  [/STOWARZYSZENIE/, 'association'],
  [/PRZEDSIĘBIORSTWO PAŃSTWOWE/, 'state_enterprise'],
  [/ODDZIAŁ ZAGRANICZNEGO/, 'foreign_branch'],
];

export function legalFormOf(s: string | null): LegalForm {
  const u = (s ?? '').toUpperCase();
  return LEGAL_FORMS.find(([re]) => re.test(u))?.[1] ?? 'other';
}

function personOf(p: J): CanonicalPerson | null {
  const last1 = str(p?.nazwisko?.nazwiskoICzlon) ?? str(p?.nazwisko);
  const last2 = str(p?.nazwisko?.nazwiskoIICzlon);
  const last = last1 && last2 ? `${last1}-${last2}` : last1; // nazwisko dwuczłonowe
  const first = str(p?.imiona?.imie) ?? str(p?.imiona);
  if (!last || !first) return null;
  const pesel = str(p?.identyfikator?.pesel);
  const second = str(p?.imiona?.imieDrugie);
  const anonymized = /\*/.test(last + first);
  const tc = (s: string) => (anonymized ? s : titleCase(s));
  return {
    firstName: tc(first),
    secondNames: second ? tc(second) : null,
    lastName: tc(last),
    pesel: pesel && /^\d{11}$/.test(pesel) ? pesel : null,
    peselMasked: pesel && !/^\d{11}$/.test(pesel) ? pesel : null,
    anonymized,
  };
}

/** Wspólnik/akcjonariusz może być osobą albo podmiotem (nazwa + KRS/REGON). */
function holderOf(p: J): CanonicalRelationship['holder'] | null {
  const person = personOf(p);
  if (person) return { person };
  const name = str(p?.nazwa);
  if (!name) return null;
  // API: "krs": { "krs": "0000303299" }; "0000000000" oznacza brak numeru (np. podmiot zagraniczny)
  const krsRaw = str(p?.krs?.krs) ?? str(p?.krs) ?? str(p?.identyfikator?.krs);
  const krs = krsRaw && !/^0+$/.test(krsRaw) ? normalizeKrs(krsRaw) : null;
  return { entity: { name, krs, regon: normalizeRegon(str(p?.identyfikator?.regon)) } };
}

function boardRole(fn: string | null): RelationRole {
  const u = (fn ?? '').toUpperCase();
  return /(^|\s)PREZES/.test(u) && !/WICEPREZES/.test(u) ? 'board_president' : 'board_member';
}

export function mapOdpis(json: J): KrsExtract {
  const warnings: string[] = [];
  const odpis = json?.odpis ?? json;
  const head = odpis?.naglowekA ?? {};
  const d1 = odpis?.dane?.dzial1 ?? {};
  const d2 = odpis?.dane?.dzial2 ?? {};
  const d3 = odpis?.dane?.dzial3 ?? {};
  const d6 = odpis?.dane?.dzial6 ?? {};

  // oddział zagranicznego przedsiębiorcy ma te same pola pod innymi nazwami węzłów
  const dp = d1.danePodmiotu ?? d1.danePodmiotuZagranicznego ?? {};
  const seat = d1.siedzibaIAdres ?? d1.siedzibaIAdresPodmiotuZagranicznego ?? {};
  const nip = str(dp?.identyfikatory?.nip);
  const regon = normalizeRegon(str(dp?.identyfikatory?.regon));
  const krs = normalizeKrs(str(head.numerKRS) ?? '');
  const name = str(dp.nazwa)?.replace(/\s+/g, ' ') ?? null; // w odpisach zdarzają się podwójne spacje i końce wiersza
  if (!name) throw new Error('Odpis KRS bez nazwy podmiotu');
  if (nip && !isValidNip(nip)) warnings.push(`Niepoprawny NIP w odpisie: ${nip}`);
  if (JSON.stringify(d2).includes('*')) warnings.push('Dane osób fizycznych zanonimizowane w API KRS (nie da się ich powiązać między spółkami)');

  // prosta spółka akcyjna ma osobny węzeł z kapitałem akcyjnym
  const capitalNode = d1?.kapital?.wysokoscKapitaluZakladowego ?? d1?.kapitalPSA?.wysokoscKapitaluAkcyjnego ?? null;
  const capital = parsePlAmount(capitalNode?.wartosc ?? null);
  const capitalPaid = parsePlAmount(d1?.kapital?.czescKapitaluWplaconegoPokrytego?.wartosc ?? d1?.kapital?.wartoscCzesciKapitaluWplaconego?.wartosc ?? null);

  // status: trwające postępowanie z działu 6 (zakończone się nie liczą), wykreślenie z nagłówka
  const deregistered = str(head.dataWykreslenia) || /WYKRE/i.test(str(head.stanPozycji) ?? '');
  const proceeding = deregistered ? null : currentProceeding(d6);
  const status: EntityStatus = deregistered ? 'deregistered' : proceeding?.status ?? 'active';

  const siedziba = seat.siedziba ?? {};
  const adres = seat.adres ?? {};

  const pkd: KrsExtract['entity']['pkd'] = [];
  const pkdCode = (p: J) => {
    const dz = str(p.kodDzial), kl = str(p.kodKlasa), pod = str(p.kodPodklasa);
    return dz && kl && pod ? `${dz}.${kl}.${pod}` : null;
  };
  for (const p of arr(d3?.przedmiotDzialalnosci?.przedmiotPrzewazajacejDzialalnosci)) {
    const c = pkdCode(p); if (c) pkd.push({ version: '2007', code: c, isPrimary: true, name: str(p.opis) });
  }
  for (const p of arr(d3?.przedmiotDzialalnosci?.przedmiotPozostalejDzialalnosci)) {
    const c = pkdCode(p); if (c) pkd.push({ version: '2007', code: c, isPrimary: false, name: str(p.opis) });
  }
  // Wersja PKD dla całej listy: kod spoza PKD 2007 oznacza listę w PKD 2025.
  const pkdVersion = detectPkdVersion(pkd.map((p) => p.code));
  for (const p of pkd) p.version = pkdVersion;
  // PKD 2025: kod 2025 rozpoznajemy po formacie (spółki aktualizują wpisy do 31.12.2026);
  // dokładną wersję klasyfikacji rozstrzyga loader na podstawie słownika i daty wpisu.

  const rel: CanonicalRelationship[] = [];
  // dział 1: wspólnicy sp. z o.o., jedyny akcjonariusz, wspólnicy spółek osobowych
  for (const w of arr(d1.wspolnicySpzoo)) {
    const holder = holderOf(w);
    if (!holder) { warnings.push('Wspólnik bez danych identyfikujących'); continue; }
    const shares = parseSharesText(str(w.posiadaneUdzialy), capital);
    // „całość udziałów” bywa zaznaczona przy kilku wspólnikach, więc wierzymy jej tylko przy jednym
    const only = w.czyPosiadaCaloscUdzialow === true && arr(d1.wspolnicySpzoo).length === 1;
    rel.push({
      holder, role: 'shareholder', sharesCount: shares.count, sharesValue: shares.value,
      ownershipPct: only ? 100 : shares.value !== null && capital ? round4((shares.value / capital) * 100) : null,
      isSoleShareholder: !!w.czyPosiadaCaloscUdzialow,
    });
  }
  for (const w of arr(d1.jedynyAkcjonariusz)) {
    const holder = holderOf(w);
    // "jedyny akcjonariusz" bywa wpisany z czyPosiadaCaloscAkcji = false – wtedy nie zakładamy 100%
    const all = w.czyPosiadaCaloscAkcji === true;
    if (holder) rel.push({ holder, role: 'shareholder', ownershipPct: all ? 100 : null, isSoleShareholder: all });
  }
  // spółki osobowe: jedna lista wspólników. W komandytowej o roli decyduje znacznik komandytariusza,
  // w komandytowo-akcyjnej odpis wymienia tylko komplementariuszy, w jawnej i partnerskiej wszyscy są równi.
  const form = legalFormOf(str(dp.formaPrawna));
  for (const w of arr(d1.wspolnicyPartnerzy)) {
    const holder = holderOf(w);
    if (!holder) { warnings.push('Wspólnik bez danych identyfikujących'); continue; }
    const limited = w.czyJestKomandytariuszem === true;
    const role: RelationRole = limited ? 'limited_partner' : form === 'sp_k' || form === 'ska' ? 'general_partner' : 'shareholder';
    rel.push({ holder, role, functionTitle: limited ? limitTitle(str(w.wysokoscSumyKomandytowej)) : null });
  }

  // dział 2: zarząd, organ nadzoru, prokurenci
  const repr = d2.reprezentacja ?? null;
  for (const m of arr(repr?.sklad)) {
    const person = personOf(m);
    if (!person) continue;
    if (m.czyZawieszona === true) warnings.push('Zawieszony członek organu');
    rel.push({ holder: { person }, role: boardRole(str(m.funkcjaWOrganie)), functionTitle: safeFunction(str(m.funkcjaWOrganie)) });
  }
  // osoby reprezentujące przedsiębiorcę zagranicznego w oddziale: często bez wpisanej funkcji
  for (const m of arr(d2.osobyReprezentujacePZ)) {
    const person = personOf(m);
    if (person) rel.push({ holder: { person }, role: 'board_member', functionTitle: safeFunction(str(m.funkcjaWOddziale)) ?? 'REPREZENTANT W ODDZIALE' });
  }
  for (const organ of arr(d2.organNadzoru)) {
    const role: RelationRole = /KOMISJA REWIZYJNA/i.test(str(organ.nazwa) ?? '') ? 'audit_committee' : 'supervisory_board';
    for (const m of arr(organ.sklad)) {
      const person = personOf(m);
      if (person) rel.push({ holder: { person }, role, functionTitle: safeFunction(str(m.funkcjaWOrganie)) ?? safeFunction(str(organ.nazwa)) });
    }
  }
  for (const p of arr(d2.prokurenci)) {
    const person = personOf(p);
    if (person) rel.push({ holder: { person }, role: 'proxy', functionTitle: proxyKind(str(p.rodzajProkury)) });
  }
  for (const l of arr(d6.likwidacja).flatMap((x) => arr(x.likwidatorzy))) {
    const person = personOf(l);
    if (person) rel.push({ holder: { person }, role: 'liquidator' });
  }

  return {
    entity: {
      krs, nip: nip && isValidNip(nip) ? nip : null, regon,
      registry: str(head.rejestr) === 'RejS' ? 'krs_s' : 'krs_p',
      country: 'PL', name, legalForm: form, status, statusSince: proceeding?.since ?? null, filings: lastFilings(d3),
      registeredAt: toIsoDate(str(head.dataRejestracjiWKRS)),
      deregisteredAt: toIsoDate(str(head.dataWykreslenia)),
      shareCapital: capital, shareCapitalPaid: capitalPaid,
      capitalCurrency: str(capitalNode?.waluta) ?? 'PLN',
      address: {
        voivodeship: str(siedziba.wojewodztwo)?.toLowerCase() ?? null,
        county: str(siedziba.powiat), municipality: str(siedziba.gmina),
        city: str(adres.miejscowosc) ?? str(siedziba.miejscowosc),
        postalCode: polishPostalCode(str(adres.kodPocztowy)), street: str(adres.ulica),
        buildingNo: str(adres.nrDomu), unitNo: str(adres.nrLokalu),
        terytVoiv: terytOfVoivodeship(str(siedziba.wojewodztwo)),
        country: str(adres.kraj) ?? 'POLSKA',
      },
      email: str(seat.adresPocztyElektronicznej),
      website: str(seat.adresStronyInternetowej),
      pkd,
    },
    representation: repr ? { bodyName: str(repr.nazwaOrganu), rule: str(repr.sposobReprezentacji) } : null,
    relationships: rel,
    lastEntry: {
      no: head.numerOstatniegoWpisu ? Number(head.numerOstatniegoWpisu) : null,
      date: toIsoDate(str(head.dataOstatniegoWpisu)),
      court: str(head.oznaczenieSaduDokonujacegoOstatniegoWpisu),
      signature: str(head.sygnaturaAktSprawyDotyczacejOstatniegoWpisu),
    },
    asOf: toIsoDate(str(head.stanZDnia)),
    warnings,
  };
}

/** „SUMA KOMANDYTOWA 333 333,34 PLN”: tylko kwota i waluta, bez reszty opisu z odpisu. */
function limitTitle(text: string | null): string | null {
  const m = text && /^([\d\s.]+(?:,\d{1,2})?)\s*(ZŁ(?:OTYCH)?|[A-Z]{3})?\.?\s*(?:\(|SŁOWNIE|$)/i.exec(text);
  const n = m ? parsePlAmount(m[1]!) : null;
  if (n === null) return null;
  const [int, dec] = n.toFixed(2).split('.');
  return `SUMA KOMANDYTOWA ${int!.replace(/\B(?=(\d{3})+$)/g, ' ')},${dec} ${/zł/i.test(m![2] ?? 'ZŁ') ? 'PLN' : m![2]!.toUpperCase()}`;
}

const round4 = (n: number) => Math.round(n * 1e4) / 1e4;
