/**
 * Konektor Wykazu podatników VAT (Biała Lista, Ministerstwo Finansów), bez klucza.
 *   GET https://wl-api.mf.gov.pl/api/search/nip/{nip}?date=YYYY-MM-DD
 * MF ogranicza liczbę zapytań wyszukujących dziennie; limit ustawiamy w .env
 * (VAT_WHITELIST_DAILY_QUOTA), a przy większej skali przechodzimy na plik płaski MF.
 */
import type { Connector, FetchContext, RawFetch } from '../core/types.js';
import { httpGet } from '../core/http.js';
import { sha256 } from '../core/with-policies.js';
import { normalizeNip } from '../../lib/identifiers.js';
import type { VatStatusExtract } from '../core/canonical.js';

export const VAT_BASE_URL = process.env.VAT_WHITELIST_BASE_URL ?? 'https://wl-api.mf.gov.pl/api';

export interface VatQuery { nip: string; date: string }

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
    const { body } = await httpGet(`${VAT_BASE_URL}/search/nip/${nip}?date=${q.date}`, { signal: ctx.signal });
    return [{ source: 'vat_whitelist', kind: 'vat_search', externalId: `${nip}:${q.date}`, contentType: 'application/json', body, sha256: sha256(body), fetchedAt: new Date(), fromCache: false }];
  },

  map(raw) {
    const j = JSON.parse(Buffer.from(raw.body).toString('utf8'));
    const [nip, date] = raw.externalId.split(':') as [string, string];
    const s = j?.result?.subject ?? null;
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
      mfRequestId: j?.result?.requestId ?? null,
    };
  },
};
