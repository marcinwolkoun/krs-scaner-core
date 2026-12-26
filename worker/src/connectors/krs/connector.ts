/**
 * Konektor API KRS (Ministerstwo Sprawiedliwości), bez klucza.
 *   GET https://api-krs.ms.gov.pl/api/krs/OdpisAktualny/{krs}?rejestr=P&format=json
 *   GET https://api-krs.ms.gov.pl/api/krs/OdpisPelny/{krs}?rejestr=P&format=json
 * rejestr=P (przedsiębiorcy) lub S (stowarzyszenia); przy 404 próbujemy S.
 *
 * UWAGA: mapper napisano na podstawie znanego kształtu odpisu JSON. Przed
 * produkcją trzeba nagrać prawdziwe odpowiedzi (CONNECTOR_KRS_MODE=record)
 * i dopasować ścieżki tam, gdzie testy na nagraniach pokażą różnice.
 */
import type { Connector, FetchContext, RawFetch } from '../core/types.js';
import { HttpError, httpGet } from '../core/http.js';
import { sha256 } from '../core/with-policies.js';
import { normalizeKrs } from '../../lib/identifiers.js';
import { mapOdpis } from './mapper.js';
import type { KrsExtract } from '../core/canonical.js';

export const KRS_BASE_URL = process.env.KRS_API_BASE_URL ?? 'https://api-krs.ms.gov.pl/api/krs';

export interface KrsQuery { krs: string; kind?: 'aktualny' | 'pelny' }

export const krsConnector: Connector<KrsQuery, KrsExtract> = {
  id: 'krs',
  // API nie publikuje limitów; domyślnie ostrożnie, zasilanie pełnym rejestrem ustawia wartości w workflow.
  // Przy 429 i 5xx działa retry z narastającą przerwą, a po 10 błędach z rzędu przerwa 5 minut.
  rateLimit: { rps: Number(process.env.KRS_RPS ?? 2), maxConcurrency: Number(process.env.KRS_MAX_IN_FLIGHT ?? 2) },
  cache: { ttlSeconds: 12 * 3600, serveStaleOnError: true },
  retry: {
    attempts: 4,
    baseDelayMs: 1000,
    retryOn: (s) => s === 'network' || s === 429 || (typeof s === 'number' && s >= 500),
    breaker: { failureThreshold: 10, cooldownMs: 5 * 60_000 },
  },
  cacheKey: (q) => `${q.kind ?? 'aktualny'}:${normalizeKrs(q.krs)}`,

  async fetch(q: KrsQuery, ctx: FetchContext): Promise<RawFetch[]> {
    const krs = normalizeKrs(q.krs);
    if (!krs) throw new Error(`Niepoprawny numer KRS: ${q.krs}`);
    const path = q.kind === 'pelny' ? 'OdpisPelny' : 'OdpisAktualny';
    let lastErr: unknown;
    for (const rejestr of ['P', 'S']) {
      try {
        const { body } = await httpGet(`${KRS_BASE_URL}/${path}/${krs}?rejestr=${rejestr}&format=json`, { signal: ctx.signal });
        // 204 bez treści: brak odpisu w tym rejestrze (np. podmiot wykreślony) – traktujemy jak 404
        if (body.length === 0) throw new HttpError(404, `Brak odpisu ${krs} (rejestr ${rejestr})`);
        return [{
          source: 'krs', kind: q.kind === 'pelny' ? 'odpis_pelny' : 'odpis_aktualny', externalId: krs,
          contentType: 'application/json', body, sha256: sha256(body), fetchedAt: new Date(), fromCache: false,
        }];
      } catch (e) {
        lastErr = e;
        if (!(e instanceof HttpError && e.status === 404)) throw e;
      }
    }
    throw lastErr;
  },

  map(raw) {
    return mapOdpis(JSON.parse(Buffer.from(raw.body).toString('utf8')));
  },
};
