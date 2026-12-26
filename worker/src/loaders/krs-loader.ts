/**
 * Zapis wyniku konektora KRS: podmiot, PKD, reprezentacja, powiązania.
 * Powiązania synchronizujemy różnicowo: nowe wstawiamy, a te, których nie ma
 * już w odpisie, zamykamy datą (valid_to), dzięki czemu powstaje historia.
 */
import type { CanonicalRelationship, KrsExtract } from '../connectors/core/canonical.js';
import type { Sql } from './db.js';
import { resolvePerson } from './identity.js';
import { ensurePkd } from './pkd-dictionary.js';

export interface LoadResult { entityId: string; created: boolean; relationshipsAdded: number; relationshipsClosed: number; warnings: string[] }

export async function upsertEntity(sql: Sql, e: KrsExtract['entity'], source: 'krs' | 'mock' | 'manual' = 'krs'): Promise<{ id: string; created: boolean }> {
  const a = e.address ?? {};
  const [row] = await sql<{ id: string; created: boolean }[]>`
    insert into public.entity (registry, krs, nip, regon, country, name, legal_form, status, registered_at, deregistered_at,
      share_capital, share_capital_paid, capital_currency, voivodeship, county, municipality, city, postal_code, street,
      building_no, unit_no, teryt_voiv, website, email, last_synced_at)
    values (${e.registry ?? 'krs_p'}, ${e.krs ?? null}, ${e.nip ?? null}, ${e.regon ?? null}, ${e.country ?? 'PL'}, ${e.name},
      ${e.legalForm}, ${e.status}, ${e.registeredAt ?? null}, ${e.deregisteredAt ?? null}, ${e.shareCapital ?? null},
      ${e.shareCapitalPaid ?? null}, ${e.capitalCurrency ?? 'PLN'}, ${a.voivodeship ?? null}, ${a.county ?? null},
      ${a.municipality ?? null}, ${a.city ?? null}, ${a.postalCode ?? null}, ${a.street ?? null}, ${a.buildingNo ?? null},
      ${a.unitNo ?? null}, ${a.terytVoiv ?? null}, ${e.website ?? null}, ${e.email ?? null}, now())
    on conflict (krs) do update set
      nip = coalesce(excluded.nip, entity.nip), regon = coalesce(excluded.regon, entity.regon),
      name = excluded.name, legal_form = excluded.legal_form, status = excluded.status,
      registered_at = excluded.registered_at, deregistered_at = excluded.deregistered_at,
      share_capital = excluded.share_capital, share_capital_paid = excluded.share_capital_paid,
      voivodeship = excluded.voivodeship, county = excluded.county, municipality = excluded.municipality,
      city = excluded.city, postal_code = excluded.postal_code, street = excluded.street,
      building_no = excluded.building_no, unit_no = excluded.unit_no, teryt_voiv = excluded.teryt_voiv,
      website = excluded.website, email = excluded.email, last_synced_at = now()
    returning id, (xmax = 0) as created`;
  const id = row!.id;

  // PKD: zastępujemy aktualny zestaw z danego źródła
  if (e.pkd?.length) {
    const codes = await sql<{ id: number; code: string; version: string }[]>`
      select id, code, version::text from public.pkd_code where version::text || ':' || code in ${sql(e.pkd.map((p) => `${p.version}:${p.code}`))}`;
    const byKey = new Map(codes.map((c) => [`${c.version}:${c.code}`, c.id]));
    // kody spoza słownika: uzupełniamy słownik z oficjalnej nazwy z odpisu
    for (const p of e.pkd) {
      const k = `${p.version}:${p.code}`;
      if (!byKey.has(k) && (p.version === '2007' || p.version === '2025')) {
        const pid = await ensurePkd(sql, p.version, p.code, p.name);
        if (pid) byKey.set(k, pid);
      }
    }
    await sql`update public.entity_pkd set valid_to = current_date where entity_id = ${id} and source = ${source} and valid_to is null`;
    await sql`delete from public.entity_pkd where entity_id = ${id} and source = ${source} and valid_to = current_date and valid_from = current_date`;
    // jednym zapytaniem: przy zasilaniu całym rejestrem o tempie decyduje liczba rund do bazy
    const rows = new Map<number, boolean>();
    for (const p of e.pkd) {
      const pkdId = byKey.get(`${p.version}:${p.code}`);
      if (pkdId) rows.set(pkdId, p.isPrimary);
    }
    if (rows.size) {
      await sql`
        insert into public.entity_pkd (entity_id, pkd_id, is_primary, source, valid_from)
        select ${id}, x.pkd_id, x.is_primary, ${source}::data_source, current_date
        from unnest(${[...rows.keys()]}::int[], ${[...rows.values()].map(String)}::text[]::boolean[]) as x(pkd_id, is_primary)
        on conflict (entity_id, pkd_id, source) do update set is_primary = excluded.is_primary, valid_to = null`;
    }
    const primary = e.pkd.find((p) => p.isPrimary);
    const primaryId = primary ? byKey.get(`${primary.version}:${primary.code}`) : undefined;
    if (primaryId) await sql`update public.entity set primary_pkd_id = ${primaryId} where id = ${id}`;
  }
  return { id, created: row!.created };
}

/** Podmiot-posiadacz bez pełnego odpisu (np. spółka-matka, podmiot zagraniczny). */
async function resolveHolderEntity(sql: Sql, h: { name: string; krs?: string | null; regon?: string | null; nip?: string | null; country?: string | null }): Promise<string> {
  if (h.krs) {
    const [hit] = await sql<{ id: string }[]>`select id from public.entity where krs = ${h.krs}`;
    if (hit) return hit.id;
  }
  if (h.regon) {
    const [hit] = await sql<{ id: string }[]>`select id from public.entity where regon = ${h.regon}`;
    if (hit) return hit.id;
  }
  const hasPlId = !!(h.krs || h.regon || h.nip);
  // podmiot bez polskiego identyfikatora: zagraniczny albo nieustalony ('ZZ'); szukamy po nazwie, by nie dublować
  const country = h.country ?? (hasPlId ? 'PL' : 'ZZ');
  if (!hasPlId) {
    const [hit] = await sql<{ id: string }[]>`select id from public.entity where krs is null and regon is null and nip is null and name_norm = public.normalize_text(${h.name}) and country = ${country} limit 1`;
    if (hit) return hit.id;
  }
  const [row] = await sql<{ id: string }[]>`
    insert into public.entity (registry, krs, regon, nip, country, name, legal_form)
    values (${country !== 'PL' ? 'foreign' : h.krs ? 'krs_p' : 'none'}, ${h.krs ?? null}, ${h.regon ?? null}, ${h.nip ?? null},
            ${country}, ${h.name}, ${country !== 'PL' ? 'foreign_company' : 'other'})
    on conflict (krs) do update set name = entity.name
    returning id`;
  // spółka-matka z KRS: kolejkujemy pobranie jej pełnego odpisu
  if (h.krs) await sql`insert into etl.sync_state (entity_id, source) values (${row!.id}, 'krs') on conflict do nothing`;
  return row!.id;
}

export async function loadKrsExtract(sql: Sql, x: KrsExtract, opts: { source?: 'krs' | 'mock'; asOf?: string } = {}): Promise<LoadResult> {
  const source = opts.source ?? 'krs';
  const asOf = opts.asOf ?? x.asOf ?? new Date().toISOString().slice(0, 10);
  return sql.begin(async (tx) => {
    const t = tx as unknown as Sql;
    const { id: entityId, created } = await upsertEntity(t, x.entity, source);

    if (x.representation) {
      await t`
        insert into public.entity_representation (entity_id, body_name, representation_rule)
        values (${entityId}, ${x.representation.bodyName}, ${x.representation.rule})
        on conflict (entity_id) do update set body_name = excluded.body_name, representation_rule = excluded.representation_rule, updated_at = now()`;
    }

    // aktualny stan krawędzi z tego źródła (bez beneficjentów, którzy przychodzą z CRBR)
    const existing = await t<{ id: string; key: string }[]>`
      select id, role::text || '|' || coalesce(holder_person_id::text, 'e:' || holder_entity_id::text) as key
      from public.relationship
      where target_entity_id = ${entityId} and source = ${source} and valid_to is null and role <> 'beneficial_owner'`;
    const existingByKey = new Map(existing.map((r) => [r.key, r.id]));
    const seen = new Set<string>();
    let added = 0;

    for (const rel of x.relationships) {
      // udział spoza 0–100% to błąd przeliczenia kapitału w odpisie: zapisujemy powiązanie bez procentu
      const r = rel.ownershipPct != null && !(rel.ownershipPct >= 0 && rel.ownershipPct <= 100) ? { ...rel, ownershipPct: null } : rel;
      const holder = await holderIds(t, r, x.entity.krs ?? entityId);
      if (!holder || holder.entityId === entityId) continue; // spółka z udziałami własnymi: to nie jest powiązanie
      const key = `${r.role}|${holder.personId ?? 'e:' + holder.entityId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const exId = existingByKey.get(key);
      if (exId) {
        await t`update public.relationship set function_title = ${r.functionTitle ?? null}, shares_count = ${r.sharesCount ?? null},
                  shares_value = ${r.sharesValue ?? null}, ownership_pct = ${r.ownershipPct ?? null},
                  is_sole_shareholder = ${r.isSoleShareholder ?? false} where id = ${exId}`;
        continue;
      }
      await t`
        insert into public.relationship (target_entity_id, holder_person_id, holder_entity_id, role, function_title,
          shares_count, shares_value, ownership_pct, voting_pct, is_sole_shareholder, valid_from, source, source_ref)
        values (${entityId}, ${holder.personId}, ${holder.entityId}, ${r.role}, ${r.functionTitle ?? null},
          ${r.sharesCount ?? null}, ${r.sharesValue ?? null}, ${r.ownershipPct ?? null}, ${r.votingPct ?? null},
          ${r.isSoleShareholder ?? false}, ${r.validFrom ?? (created ? x.entity.registeredAt ?? null : asOf)}, ${source},
          ${r.sourceRef ?? (x.lastEntry.no ? `wpis ${x.lastEntry.no}` : null)})`;
      added++;
    }
    const toClose = [...existingByKey.entries()].filter(([k]) => !seen.has(k)).map(([, id]) => id);
    if (toClose.length) await t`update public.relationship set valid_to = ${asOf} where id in ${t(toClose)}`;

    if (x.lastEntry.no && x.lastEntry.date) {
      await t`
        insert into public.krs_entry (entity_id, entry_no, entry_date, court, case_signature)
        values (${entityId}, ${x.lastEntry.no}, ${x.lastEntry.date}, ${x.lastEntry.court}, ${x.lastEntry.signature})
        on conflict (entity_id, entry_no) do nothing`;
    }
    return { entityId, created, relationshipsAdded: added, relationshipsClosed: toClose.length, warnings: x.warnings };
  });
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

async function holderIds(sql: Sql, r: CanonicalRelationship, scope: string): Promise<{ personId: string | null; entityId: string | null } | null> {
  if ('person' in r.holder) return { personId: (await resolvePerson(sql, r.holder.person, scope)).id, entityId: null };
  return { personId: null, entityId: await resolveHolderEntity(sql, r.holder.entity) };
}
