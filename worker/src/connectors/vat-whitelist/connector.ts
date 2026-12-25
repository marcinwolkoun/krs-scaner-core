/**
 * Konektor Wykazu podatników VAT (Biała Lista, Ministerstwo Finansów), bez klucza.
 *   GET https://wykazpodatnikowvat.mf.gov.pl/api/search/nip/{nip}?date=YYYY-MM-DD
 *   (stary host wl-api.mf.gov.pl wyłączony 1.12.2026; od tego dnia wszystkie zapytania VAT kończyły się „fetch failed”)
 * MF ogranicza liczbę zapytań wyszukujących dziennie; limit ustawiamy w .env
 * (VAT_WHITELIST_DAILY_QUOTA), a przy większej skali przechodzimy na plik płaski MF.
 */
import type { Connector, FetchContext, RawFetch } from '../core/types.js';
import { httpGet } from '../core/http.js';
import { sha256 } from '../core/with-policies.js';
import { normalizeNip } from '../../lib/identifiers.js';
import type { VatStatusExtract } from '../core/canonical.js';

export const VAT_BASE_URL = process.env.VAT_WHITELIST_BASE_URL ?? 'https://wykazpodatnikowvat.mf.gov.pl/api';

/**
 * GET do białej listy: bezpośrednio albo przez pośrednika we Frankfurcie (funkcja msig-proxy, ?wl=ścieżka),
 * gdy ustawiono VAT_PROXY_URL. Limit MF liczony jest na adres IP (search: 100 zapytań/dzień po 30 NIP).
 */
export function vatGet(path: string, signal?: AbortSignal) {
  const proxy = process.env.VAT_PROXY_URL;
  if (proxy) return httpGet(`${proxy}?wl=${encodeURIComponent(path)}`, { signal, timeoutMs: 40_000, headers: { 'x-proxy-key': process.env.MSIG_PROXY_KEY ?? '' } });
  return httpGet(`${VAT_BASE_URL}${path}`, { signal });
}

export interface VatQuery { nip: string; date: string }
export interface VatBatchQuery { nips: string[]; date: string }

/** Podmiot z odpowiedzi MF -> status VAT (brak podmiotu = brak na liście). */
export function subjectToExtract(nip: string, date: string, s: any, requestId: string | null): VatStatusExtract {
  const statusRaw = (s?.statusVat ?? '') as string;
  return {
    nip, asOfDate: date,
    name: s?.name ?? null, krs: s?.krs ?? null, regon: s?.regon ?? null,
    status: statusRaw === 'Czynny' ? 'active' : statusRaw === 'Zwolniony' ? 'exempt' : 'not_registered',
    registrationDate: s?.registrationLegalDate ?? null,
    removalDate: s?.removalDate ?? null,
    removalBasis: s?.removalBasis ?? null,
    restorationDate: s?.restorationDate ?? null,
    accounts: Array.isArray(s?.accountNumbers) ? s.accountNumbers : [],
    hasVirtualAccounts: !!s?.hasVirtualAccounts,
    mfRequestId: requestId,
  };
}

export const vatWhitelistConnector: Connector<VatQuery, VatStatusExtract> = {
  id: 'vat_whitelist',
  rateLimit: { rps: 1, maxConcurrency: 1, dailyQuota: Number(process.env.VAT_WHITELIST_DAILY_QUOTA ?? 90) },
  cache: { ttlSeconds: 24 * 3600, serveStaleOnError: false }, // status VAT na dany dzień: brak "nieaktualnych" odpowiedzi
  retry: {
    attempts: 3, baseDelayMs: 2000,
    retryOn: (s) => s === 'network' || (typeof s === 'number' && s >= 500),
    breaker: { failureThreshold: 5, cooldownMs: 10 * 60_000 },
  },
  cacheKey: (q) => `nip:${normalizeNip(q.nip)}:${q.date}`,

  async fetch(q: VatQuery, ctx: FetchContext): Promise<RawFetch[]> {
    const nip = normalizeNip(q.nip);
    if (!nip) throw new Error(`Niepoprawny NIP: ${q.nip}`);
    const { body } = await vatGet(`/search/nip/${nip}?date=${q.date}`, ctx.signal);
    return [{ source: 'vat_whitelist', kind: 'vat_search', externalId: `${nip}:${q.date}`, contentType: 'application/json', body, sha256: sha256(body), fetchedAt: new Date(), fromCache: false }];
  },

  map(raw) {
    const j = JSON.parse(Buffer.from(raw.body).toString('utf8'));
    const [nip, date] = raw.externalId.split(':') as [string, string];
    return subjectToExtract(nip, date, j?.result?.subject ?? null, j?.result?.requestId ?? null);
  },
};

/**
 * Ta sama Biała Lista, do 30 NIP w jednym zapytaniu: GET /search/nips/{nip1,nip2,...}?date=...
 * Limit MF liczy zapytania, więc paczka 30 NIP sprawdza 30 razy więcej spółek przy tym samym limicie.
 */
export const VAT_BATCH_SIZE = 30;
export const vatWhitelistBatchConnector: Connector<VatBatchQuery, VatStatusExtract[]> = {
  ...(vatWhitelistConnector as unknown as Omit<Connector<VatBatchQuery, VatStatusExtract[]>, 'cacheKey' | 'fetch' | 'map'>),
  cacheKey: (q) => `nips:${q.nips.map(normalizeNip).join(',')}:${q.date}`,

  async fetch(q: VatBatchQuery, ctx: FetchContext): Promise<RawFetch[]> {
    const nips = q.nips.map(normalizeNip).filter((n): n is string => !!n).slice(0, VAT_BATCH_SIZE);
    if (!nips.length) throw new Error('Brak poprawnych NIP');
    const { body } = await vatGet(`/search/nips/${nips.join(',')}?date=${q.date}`, ctx.signal);
    return [{ source: 'vat_whitelist', kind: 'vat_search', externalId: `${nips.join(',')}:${q.date}`, contentType: 'application/json', body, sha256: sha256(body), fetchedAt: new Date(), fromCache: false }];
  },

  map(raw) {
    const j = JSON.parse(Buffer.from(raw.body).toString('utf8'));
    const [list, date] = raw.externalId.split(':') as [string, string];
    const requestId = j?.result?.requestId ?? null;
    // Tylko NIP, dla których MF zwrócił wpis bez błędu; pominięte nie są oznaczane jako „brak na liście”.
    const byNip = new Map<string, unknown>();
    for (const e of Array.isArray(j?.result?.entries) ? j.result.entries : []) {
      if (!e?.identifier || e?.error || !Array.isArray(e?.subjects)) continue;
      byNip.set(String(e.identifier), e.subjects[0] ?? null);
    }
    return list.split(',').filter((nip) => byNip.has(nip)).map((nip) => subjectToExtract(nip, date, byNip.get(nip), requestId));
  },
};
