/**
 * Magazyn dla cache i limitów. Produkcja: Redis (współdzielony przez
 * wszystkie instancje workera). Testy i tryb mock: pamięć procesu.
 */
import type { Redis } from 'ioredis';

export interface KvStore {
  get(key: string): Promise<Buffer | null>;
  set(key: string, value: Buffer, ttlSeconds: number): Promise<void>;
  /** inkrementuje licznik okna czasowego i zwraca nową wartość */
  incr(key: string, ttlMs: number): Promise<number>;
}

export class MemoryStore implements KvStore {
  private data = new Map<string, { v: Buffer | number; exp: number }>();
  constructor(private now: () => number = Date.now) {}
  private alive(key: string) {
    const e = this.data.get(key);
    if (e && e.exp <= this.now()) { this.data.delete(key); return undefined; }
    return e;
  }
  async get(key: string) { const e = this.alive(key); return e && Buffer.isBuffer(e.v) ? e.v : null; }
  async set(key: string, value: Buffer, ttlSeconds: number) { this.data.set(key, { v: value, exp: this.now() + ttlSeconds * 1000 }); }
  async incr(key: string, ttlMs: number) {
    const e = this.alive(key);
    const v = (e && typeof e.v === 'number' ? e.v : 0) + 1;
    this.data.set(key, { v, exp: e?.exp ?? this.now() + ttlMs });
    return v;
  }
}

export class RedisStore implements KvStore {
  constructor(private redis: Redis, private prefix = 'krs:') {}
  async get(key: string) { return this.redis.getBuffer(this.prefix + key); }
  async set(key: string, value: Buffer, ttlSeconds: number) {
    if (ttlSeconds > 0) await this.redis.set(this.prefix + key, value, 'EX', ttlSeconds);
  }
  async incr(key: string, ttlMs: number) {
    const k = this.prefix + key;
    const [[, n]] = (await this.redis.multi().incr(k).pexpire(k, ttlMs, 'NX').exec()) as [[unknown, number]];
    return n;
  }
}
