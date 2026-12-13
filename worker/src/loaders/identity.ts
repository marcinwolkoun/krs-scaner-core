/**
 * Tożsamość osób. Pełny PESEL (jeśli źródło go poda) zamieniamy na HMAC-SHA256
 * z sekretem PERSON_ID_PEPPER i nigdy nie zapisujemy. Bez PESEL dopasowujemy po
 * kluczu: imię | drugie imiona | nazwisko | maska PESEL z odpisu.
 */
import { createHmac } from 'node:crypto';
import type { CanonicalPerson } from '../connectors/core/canonical.js';
import type { Sql } from './db.js';

const norm = (s: string | null | undefined) =>
  (s ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/ł/gi, 'l').toLowerCase().replace(/[^a-z0-9*]+/g, ' ').trim();

/** Klucz osoby zanonimizowanej w obrębie spółki (scope = KRS lub id podmiotu). */
export function anonKey(p: CanonicalPerson, scope: string): string {
  return `anon|${scope}|${identityKey(p)}`;
}

export function identityKey(p: CanonicalPerson): string {
  return [norm(p.firstName), norm(p.secondNames), norm(p.lastName), norm(p.peselMasked)].join('|');
}

export function peselHmac(pesel: string, pepper = process.env.PERSON_ID_PEPPER): Buffer {
  if (!pepper) throw new Error('Brak PERSON_ID_PEPPER – nie można bezpiecznie przetworzyć PESEL');
  return createHmac('sha256', pepper).update(pesel).digest();
}

/** Znajduje albo tworzy osobę. Zwraca id i pewność dopasowania. */
export async function resolvePerson(sql: Sql, p: CanonicalPerson, scope?: string): Promise<{ id: string; confidence: number }> {
  // osoba zanonimizowana przez API KRS: osobny rekord w obrębie jednej spółki, bez łączenia z innymi
  const key = p.anonymized ? anonKey(p, scope ?? '') : identityKey(p);
  if (p.anonymized) {
    const [alias] = await sql<{ person_id: string }[]>`select person_id from etl.person_alias where alias_key = ${key}`;
    if (alias) return { id: alias.person_id, confidence: 0.8 };
    const [hit] = await sql<{ id: string }[]>`select id from public.person where identity_key = ${key}`;
    if (hit) return { id: hit.id, confidence: 0 };
    const [row] = await sql<{ id: string }[]>`
      insert into public.person (first_name, second_names, last_name, identity_key, identity_confidence)
      values (${p.firstName}, ${p.secondNames ?? null}, ${p.lastName}, ${key}, 0) returning id`;
    return { id: row!.id, confidence: 0 };
  }
  if (p.pesel || p.peselHmac) {
    const h = p.peselHmac ?? peselHmac(p.pesel!);
    const [hit] = await sql<{ id: string }[]>`select id from public.person where pesel_hmac = ${h}`;
    if (hit) return { id: hit.id, confidence: 1 };
    const [row] = await sql<{ id: string }[]>`
      insert into public.person (first_name, second_names, last_name, pesel_hmac, identity_key, identity_confidence, citizenship)
      values (${p.firstName}, ${p.secondNames ?? null}, ${p.lastName}, ${h}, ${key}, 1, ${p.citizenship ?? null}) returning id`;
    return { id: row!.id, confidence: 1 };
  }
  const hits = await sql<{ id: string }[]>`select id from public.person where identity_key = ${key} limit 2`;
  if (hits.length === 1) return { id: hits[0]!.id, confidence: p.peselMasked ? 0.85 : 0.6 };
  if (hits.length > 1) {
    await sql`insert into etl.review_queue (kind, payload) values ('person_ambiguous', ${sql.json({ key, candidates: hits.map((h) => h.id) })})`;
    return { id: hits[0]!.id, confidence: 0.4 };
  }
  const conf = p.peselMasked ? 0.85 : 0.6;
  const [row] = await sql<{ id: string }[]>`
    insert into public.person (first_name, second_names, last_name, identity_key, identity_confidence, citizenship)
    values (${p.firstName}, ${p.secondNames ?? null}, ${p.lastName}, ${key}, ${conf}, ${p.citizenship ?? null}) returning id`;
  return { id: row!.id, confidence: conf };
}
