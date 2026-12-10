/**
 * KRS Scaner – kontrakt konektora źródła danych (szkic architektury, etap 2).
 * Każde źródło (KRS, RDF, BIR, CRBR, Biała Lista, KRZ) implementuje ten sam
 * interfejs; rate limiting, cache, retry i tryb mock dokłada wspólny wrapper.
 */
export type SourceId = 'krs' | 'rdf' | 'regon' | 'crbr' | 'vat_whitelist' | 'krz';

/** live: prawdziwe API, mock: fixtures z repo, record: live + zapis fixture, replay: tylko z nagrań */
export type ConnectorMode = 'live' | 'mock' | 'record' | 'replay';

/** Klucze, po których źródło umie szukać. Worker mapuje je przez tabelę entity. */
export type EntityKey =
  | { kind: 'krs'; value: string }
  | { kind: 'nip'; value: string }
  | { kind: 'regon'; value: string };

export interface FetchContext {
  mode: ConnectorMode;
  signal?: AbortSignal;
  /** id przebiegu w etl.run – do logów i korelacji */
  runId: number;
}

/** Surowa odpowiedź – zapisywana 1:1 w etl.raw_document (dedup po sha256). */
export interface RawFetch {
  source: SourceId;
  kind: string;                 // 'odpis_pelny', 'fs_xml', 'bir_report', ...
  externalId: string;
  contentType: 'application/json' | 'application/xml' | 'application/zip' | 'text/xml';
  body: Uint8Array;
  sha256: string;
  fetchedAt: Date;
  fromCache: boolean;
}

export interface RateLimitPolicy {
  /** maks. żądań na sekundę (token bucket w Redis, współdzielony przez wszystkie instancje workera) */
  rps: number;
  /** opcjonalny dzienny limit (np. Biała Lista – search) */
  dailyQuota?: number;
  maxConcurrency: number;
}

export interface CachePolicy {
  /** TTL odpowiedzi w Redis; 0 = bez cache */
  ttlSeconds: number;
  /** czy zwracać przeterminowaną odpowiedź, gdy źródło nie odpowiada */
  serveStaleOnError: boolean;
}

export interface RetryPolicy {
  attempts: number;             // np. 5
  baseDelayMs: number;          // backoff wykładniczy z jitterem
  retryOn: (status: number | 'network') => boolean;
  /** circuit breaker: po N błędach z rzędu przerwa na cooldownMs */
  breaker: { failureThreshold: number; cooldownMs: number };
}

/**
 * Konektor = fetch (I/O, surowe dane) + map (czysta funkcja surowe -> DTO kanoniczne).
 * Rozdzielenie pozwala przemapować historię z etl.raw_document bez ponownego pobierania.
 */
export interface Connector<TQuery, TCanonical> {
  readonly id: SourceId;
  readonly rateLimit: RateLimitPolicy;
  readonly cache: CachePolicy;
  readonly retry: RetryPolicy;
  /** klucz cache i deduplikacji zadań w kolejce */
  cacheKey(query: TQuery): string;
  fetch(query: TQuery, ctx: FetchContext): Promise<RawFetch[]>;
  map(raw: RawFetch): TCanonical;
}
