/**
 * Dekorator konektora: tryb (live/mock/record/replay), cache, rate limiting,
 * retry z backoffem i circuit breaker. Konektory implementują tylko
 * "gołe" fetch/map, a polityki są wspólne i testowane w jednym miejscu.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Connector, ConnectorMode, FetchContext, RawFetch, SourceId } from './types.js';
import type { KvStore } from './store.js';
import { HttpError } from './http.js';

export class QuotaExceededError extends Error {}
export class CircuitOpenError extends Error {}
export class FixtureMissingError extends Error {}

export interface PolicyDeps {
  store: KvStore;
  fixturesDir: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (msg: string, extra?: Record<string, unknown>) => void;
}

export const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** Tryb konektora z .env, np. CONNECTOR_KRS_MODE=live */
export function modeFromEnv(id: SourceId, env = process.env): ConnectorMode {
  const v = env[`CONNECTOR_${id.toUpperCase()}_MODE`];
  return v === 'live' || v === 'record' || v === 'replay' || v === 'mock' ? v : 'mock';
}

const fixtureName = (key: string) => key.replace(/[^a-zA-Z0-9._-]+/g, '_');

interface StoredRaw { kind: string; externalId: string; contentType: RawFetch['contentType']; body: string; fetchedAt: string }

export function withPolicies<Q, C>(connector: Connector<Q, C>, deps: PolicyDeps) {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = deps.log ?? (() => {});
  const { id, rateLimit, cache, retry } = connector;
  let inFlight = 0;
  let consecutiveFailures = 0;
  let openUntil = 0;

  const encode = (raws: RawFetch[]) => Buffer.from(JSON.stringify(raws.map((r): StoredRaw => ({
    kind: r.kind, externalId: r.externalId, contentType: r.contentType,
    body: Buffer.from(r.body).toString('base64'), fetchedAt: r.fetchedAt.toISOString(),
  }))));
  const decode = (buf: Buffer, fromCache: boolean): RawFetch[] => (JSON.parse(buf.toString('utf8')) as StoredRaw[]).map((s) => {
    const body = new Uint8Array(Buffer.from(s.body, 'base64'));
    return { source: id, kind: s.kind, externalId: s.externalId, contentType: s.contentType, body, sha256: sha256(body), fetchedAt: new Date(s.fetchedAt), fromCache };
  });

  async function acquire() {
    for (;;) {
      if (inFlight >= rateLimit.maxConcurrency) { await sleep(50); continue; }
      const sec = Math.floor(now() / 1000);
      const n = await deps.store.incr(`rl:${id}:s:${sec}`, 2000);
      if (n <= rateLimit.rps) break;
      await sleep(1000 - (now() % 1000) + 5);
    }
    if (rateLimit.dailyQuota) {
      const day = new Date(now()).toISOString().slice(0, 10);
      const used = await deps.store.incr(`rl:${id}:day:${day}`, 26 * 3600_000);
      if (used > rateLimit.dailyQuota) throw new QuotaExceededError(`${id}: wyczerpany dzienny limit ${rateLimit.dailyQuota}`);
    }
  }

  async function liveFetch(query: Q, ctx: FetchContext): Promise<RawFetch[]> {
    if (now() < openUntil) throw new CircuitOpenError(`${id}: circuit breaker otwarty do ${new Date(openUntil).toISOString()}`);
    let lastErr: unknown;
    for (let attempt = 1; attempt <= retry.attempts; attempt++) {
      await acquire();
      inFlight++;
      try {
        const res = await connector.fetch(query, ctx);
        consecutiveFailures = 0;
        return res;
      } catch (e) {
        lastErr = e;
        if (e instanceof QuotaExceededError) throw e;
        // 404 to poprawna odpowiedź ("nie ma takiego zasobu"), nie awaria źródła: nie liczy się do breakera.
        if (e instanceof HttpError && e.status === 404) { consecutiveFailures = 0; throw e; }
        const status = e instanceof HttpError ? e.status : 'network';
        if (!retry.retryOn(status) || attempt === retry.attempts) break;
        const backoff = (e instanceof HttpError && e.retryAfterMs) || retry.baseDelayMs * 2 ** (attempt - 1) * (0.5 + Math.random());
        log(`${id}: próba ${attempt} nieudana (${status}), ponawiam za ${Math.round(backoff)} ms`);
        await sleep(backoff);
      } finally {
        inFlight--;
      }
    }
    if (++consecutiveFailures >= retry.breaker.failureThreshold) {
      openUntil = now() + retry.breaker.cooldownMs;
      log(`${id}: otwieram circuit breaker na ${retry.breaker.cooldownMs} ms`);
    }
    throw lastErr;
  }

  async function fetchRaw(query: Q, ctx: FetchContext): Promise<RawFetch[]> {
    const key = connector.cacheKey(query);
    const fixturePath = join(deps.fixturesDir, id, `${fixtureName(key)}.json`);

    if (ctx.mode === 'mock' || ctx.mode === 'replay') {
      try {
        return decode(await readFile(fixturePath), false);
      } catch {
        throw new FixtureMissingError(`${id}: brak fixture ${fixturePath} (tryb ${ctx.mode})`);
      }
    }

    const cacheKey = `cache:${id}:${key}`;
    if (cache.ttlSeconds > 0) {
      const hit = await deps.store.get(cacheKey);
      if (hit) return decode(hit, true);
    }
    let raws: RawFetch[];
    try {
      raws = await liveFetch(query, ctx);
    } catch (e) {
      if (cache.serveStaleOnError) {
        const stale = await deps.store.get(`stale:${cacheKey}`);
        if (stale) { log(`${id}: źródło niedostępne, zwracam nieaktualną odpowiedź z cache`); return decode(stale, true); }
      }
      throw e;
    }
    const enc = encode(raws);
    if (cache.ttlSeconds > 0) await deps.store.set(cacheKey, enc, cache.ttlSeconds);
    if (cache.serveStaleOnError) await deps.store.set(`stale:${cacheKey}`, enc, 30 * 24 * 3600);
    if (ctx.mode === 'record') {
      await mkdir(dirname(fixturePath), { recursive: true });
      await writeFile(fixturePath, enc);
    }
    return raws;
  }

  return {
    id,
    fetchRaw,
    async fetchAndMap(query: Q, ctx: FetchContext): Promise<{ raws: RawFetch[]; mapped: C[] }> {
      const raws = await fetchRaw(query, ctx);
      return { raws, mapped: raws.map((r) => connector.map(r)) };
    },
  };
}
