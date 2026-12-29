/**
 * Zapis wyniku konektora KRS: podmiot, PKD, reprezentacja, powiązania.
 * Powiązania synchronizujemy różnicowo: nowe wstawiamy, a te, których nie ma
 * już w odpisie, zamykamy datą (valid_to), dzięki czemu powstaje historia.
 * Sam zapis robi funkcja bazy etl.load_krs_extract, bo runner jest daleko od bazy.
 */
import type { CanonicalPerson, KrsExtract } from '../connectors/core/canonical.js';
import type { Sql } from './db.js';
import { anonKey, identityKey, peselHmac } from './identity.js';
import { ensurePkd } from './pkd-dictionary.js';

export interface LoadResult { entityId: string; created: boolean; relationshipsAdded: number; relationshipsClosed: number; warnings: string[] }

/** Id kodów PKD z bazy; słownik zmienia się rzadko, więc czytamy go raz na proces. */
const pkdIds = new WeakMap<Sql, Map<string, Promise<number | null>>>();
async function pkdId(sql: Sql, version: '2007' | '2025', code: string, name: string | null | undefined): Promise<number | null> {
  let cache = pkdIds.get(sql);
  if (!cache) {
    const rows = await sql<{ id: number; code: string; version: string }[]>`select id, code, version::text from public.pkd_code`;
    cache = pkdIds.get(sql) ?? new Map(rows.map((r) => [`${r.version}:${r.code}`, Promise.resolve(r.id)]));
    pkdIds.set(sql, cache);
  }
  const key = `${version}:${code}`;
  let id = cache.get(key);
  if (!id) {
    // kod spoza słownika: uzupełniamy słownik oficjalną nazwą z odpisu
    id = ensurePkd(sql, version, code, name);
    cache.set(key, id);
    id.catch(() => cache!.delete(key));
  }
  return id;
}

function personPayload(p: CanonicalPerson, scope: string) {
  const hmac = p.anonymized ? null : p.peselHmac ?? (p.pesel ? peselHmac(p.pesel) : null);
  return {
    first: p.firstName, second: p.secondNames ?? null, last: p.lastName, citizenship: p.citizenship ?? null,
    anon: !!p.anonymized, key: p.anonymized ? anonKey(p, scope) : identityKey(p), hmac: hmac ? hmac.toString('hex') : null,
    conf: p.anonymized ? 0 : hmac ? 1 : p.peselMasked ? 0.85 : 0.6,
  };
}

/** Zapis odpisu jednym wywołaniem bazy (etl.load_krs_extract): całość w jednej transakcji i jednej rundzie sieciowej. */
export async function loadKrsExtract(sql: Sql, x: KrsExtract, opts: { source?: 'krs' | 'mock'; asOf?: string } = {}): Promise<LoadResult> {
  const e = x.entity;
  const a = e.address ?? {};
  const pkd: [number, boolean][] = [];
  for (const p of e.pkd ?? []) {
    const id = await pkdId(sql, p.version, p.code, p.name);
    if (id) pkd.push([id, p.isPrimary]);
  }
  const payload = {
    source: opts.source ?? 'krs',
    as_of: opts.asOf ?? x.asOf ?? new Date().toISOString().slice(0, 10),
    entity: {
      registry: e.registry ?? 'krs_p', krs: e.krs ?? null, nip: e.nip ?? null, regon: e.regon ?? null, country: e.country ?? 'PL', name: e.name,
      legal_form: e.legalForm, status: e.status, status_since: e.statusSince ?? null, registered_at: e.registeredAt ?? null, deregistered_at: e.deregisteredAt ?? null,
      fs_count: e.filings?.count ?? null, fs_last_end: e.filings?.lastEnd ?? null, fs_last_filed: e.filings?.lastFiled ?? null, fs_covered_to: e.filings?.coveredTo ?? null,
      share_capital: e.shareCapital ?? null, share_capital_paid: e.shareCapitalPaid ?? null, capital_currency: e.capitalCurrency ?? 'PLN',
      voivodeship: a.voivodeship ?? null, county: a.county ?? null, municipality: a.municipality ?? null, city: a.city ?? null,
      postal_code: a.postalCode ?? null, street: a.street ?? null, building_no: a.buildingNo ?? null, unit_no: a.unitNo ?? null,
      teryt_voiv: a.terytVoiv ?? null, website: e.website ?? null, email: e.email ?? null,
    },
    pkd,
    representation: x.representation ? { body: x.representation.bodyName, rule: x.representation.rule } : null,
    entry: x.lastEntry,
    rels: x.relationships.map((r) => ({
      role: r.role, title: r.functionTitle ?? null, shares_count: r.sharesCount ?? null, shares_value: r.sharesValue ?? null,
      // udział spoza 0–100% to błąd przeliczenia kapitału w odpisie: powiązanie zostaje, bez procentu
      pct: r.ownershipPct != null && r.ownershipPct >= 0 && r.ownershipPct <= 100 ? r.ownershipPct : null,
      voting: r.votingPct ?? null, sole: r.isSoleShareholder ?? false, valid_from: r.validFrom ?? null,
      ref: r.sourceRef ?? (x.lastEntry.no ? `wpis ${x.lastEntry.no}` : null),
      person: 'person' in r.holder ? personPayload(r.holder.person, e.krs ?? '') : null,
      entity: 'entity' in r.holder ? r.holder.entity : null,
    })),
  };
  const [row] = await sql<{ r: { id: string; created: boolean; added: number; closed: number } }[]>`select etl.load_krs_extract(${sql.json(payload as never)}) as r`;
  const r = row!.r;
  return { entityId: r.id, created: r.created, relationshipsAdded: r.added, relationshipsClosed: r.closed, warnings: x.warnings };
}

/**
 * Zapis odporny na dwa przypadki z rejestru: równoległe zapisy (zakleszczenie, ten sam nowy kod PKD albo wspólnik)
 * oraz NIP/REGON zajęty przez inny wiersz. Jeśli to wspólnik zapisany wcześniej bez KRS, przejmujemy jego wiersz;
 * jeśli inna spółka ma już ten numer (pomyłka w rejestrze), zapisujemy bez niego.
 */
export async function loadKrsExtractSafely(sql: Sql, x: KrsExtract, opts: { source?: 'krs' | 'mock'; asOf?: string } = {}): Promise<LoadResult> {
  try {
    return await loadKrsExtract(sql, x, opts);
  } catch (err) {
    const e = err as { code?: string; constraint_name?: string };
    if (e.code !== '40P01' && e.code !== '23505') throw err;
    if (e.constraint_name !== 'entity_nip_key' && e.constraint_name !== 'entity_regon_key') return loadKrsExtract(sql, x, opts);
    const { krs, nip, regon } = x.entity;
    if (krs) {
      const adopted = await sql`
        update public.entity set krs = ${krs}, registry = ${x.entity.registry ?? 'krs_p'}
        where id = (select id from public.entity where krs is null and (nip = ${nip ?? null} or regon = ${regon ?? null}) limit 1)
          and not exists (select 1 from public.entity o where o.krs = ${krs}) returning id`;
      if (adopted.length) return loadAdopted(sql, x, opts);
    }
    return loadKrsExtract(sql, { ...x, entity: { ...x.entity, nip: null, regon: null } }, opts);
  }
}

async function loadAdopted(sql: Sql, x: KrsExtract, opts: { source?: 'krs' | 'mock'; asOf?: string }): Promise<LoadResult> {
  return loadKrsExtract(sql, x, opts).catch((e: { code?: string }) => {
    if (e.code === '23505') return loadKrsExtract(sql, { ...x, entity: { ...x.entity, nip: null, regon: null } }, opts);
    throw e;
  });
}
