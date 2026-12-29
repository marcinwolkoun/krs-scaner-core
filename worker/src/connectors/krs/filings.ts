/**
 * Sprawozdania finansowe z działu 3 odpisu aktualnego: za jaki okres i kiedy złożono ostatnie.
 * Okres to wolny tekst („OD 01.01.2024 DO 31.12.2024”, „1 STYCZNIA 2005 - 31 GRUDNIA 2005 R.”, „2005 ROK”).
 */
import { toIsoDate } from '../../lib/pl.js';
import { lastDateIn } from './status.js';

type J = Record<string, unknown>;
const isObj = (v: unknown): v is J => !!v && typeof v === 'object' && !Array.isArray(v);
const items = (v: unknown): J[] => (Array.isArray(v) ? v.filter(isObj) : isObj(v) ? [v] : []);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export interface Filings {
  /** Liczba wzmianek o rocznych sprawozdaniach; 0 = żadnego nie złożono. */
  count: number;
  /** Koniec najpóźniejszego okresu, za który złożono sprawozdanie; null, gdy żadnego okresu nie da się odczytać. */
  lastEnd: string | null;
  lastFiled: string | null;
  /** Koniec okresu rozliczonego: sprawozdanie albo wzmianka o braku obowiązku jego sporządzenia.
   * null przy count > 0 = nie wiadomo, bo najnowsza wzmianka ma nieczytelny okres. */
  coveredTo: string | null;
}

/** Koniec okresu z opisu; okres nie może kończyć się po dniu złożenia ani po dniu odczytu. */
export function periodEnd(text: string, notAfter: string): string | null {
  const day = lastDateIn(text, '9999');
  if (day) return day <= notAfter ? day : null;
  if (/\d[.,/-]\d/.test(text)) return null; // jest data, ale niemożliwa: samego roku z niej nie zgadujemy
  const end = `${[...text.matchAll(/(?<!\d)((?:19|20)\d{2})(?!\d)/g)].at(-1)?.[1] ?? '9999'}-12-31`;
  return end <= notAfter ? end : null;
}

export function lastFilings(d3: unknown, today = new Date().toISOString().slice(0, 10)): Filings {
  const docs = isObj(d3) && isObj(d3.wzmiankiOZlozonychDokumentach) ? d3.wzmiankiOZlozonychDokumentach : {};
  const reports = items(docs.wzmiankaOZlozeniuRocznegoSprawozdaniaFinansowego);
  const all = reports.map((r) => {
    const filed = toIsoDate(str(r.dataZlozenia));
    return { filed, end: periodEnd(str(r.zaOkresOdDo), filed && filed < today ? filed : today) };
  });
  const read = all.filter((r): r is { filed: string | null; end: string } => !!r.end)
    // za ten sam okres liczy się pierwsze złożenie, późniejsze to korekta
    .sort((a, b) => b.end.localeCompare(a.end) || (a.filed ?? '9').localeCompare(b.filed ?? '9'));
  const exempt = items(docs.wzmiankaOBrakuObowiazkuSporzadzeniaZlozeniaRocznegoSprawozdaniaFinansowego).map((r) => periodEnd(str(r.zaOkresOdDo), today) ?? '');
  const unclear = all.some((r) => !r.end && (r.filed ?? '9') > (read[0]?.filed ?? ''));
  return {
    count: reports.length, lastEnd: read[0]?.end ?? null, lastFiled: read[0]?.filed ?? null,
    coveredTo: unclear ? null : [read[0]?.end ?? '', ...exempt].sort().at(-1) || null,
  };
}
