/**
 * Uzupełnianie osób zanonimizowanych w API KRS pełnymi danymi z innego źródła
 * (podpis pod sprawozdaniem, ręcznie pobrany odpis PDF, licencjonowane API).
 *
 * Dla spółki szukamy osób zanonimizowanych, z którymi ma powiązania, i porównujemy
 * maski (pierwsza litera, długość, pierwsza cyfra PESEL). Jedno trafienie = osoba
 * zanonimizowana zostaje scalona z osobą o pełnych danych (wspólną dla wszystkich
 * spółek), a jej klucz trafia do etl.person_alias, żeby kolejna synchronizacja
 * z API KRS nie utworzyła duplikatu.
 */
import type { CanonicalPerson } from '../connectors/core/canonical.js';
import type { Sql } from '../loaders/db.js';
import { resolvePerson } from '../loaders/identity.js';
import { personMatchesMask, type FullPerson } from './mask.js';

export type EvidenceKind = 'fs_signature' | 'krs_odpis_pdf' | 'msig_entry' | 'licensed_api';

export interface Evidence {
  kind: EvidenceKind;
  source: 'rdf' | 'krs' | 'manual' | 'msig';
  rawDocumentId?: string | null;
  observedOn?: string | null;
  /** bez PESEL; np. { role: 'board_member', signedAt: '...' } */
  detail?: Record<string, unknown>;
}

export type RevealResult =
  | { action: 'merged'; personId: string; mergedFrom: string[] }
  | { action: 'matched'; personId: string }
  | { action: 'unmatched'; personId: string }
  | { action: 'ambiguous'; personId: null; candidates: string[] };

interface AnonRow { id: string; first_name: string; second_names: string | null; last_name: string; identity_key: string }

const peselMaskOf = (key: string) => {
  const last = key.split('|').at(-1) ?? '';
  return /^\d\*+$/.test(last) ? last : null;
};

export interface RevealInput extends FullPerson {
  /** drugi wariant nazwiska (np. przeniesienie wiersza w MSiG) */
  lastNameAlt?: string | null;
  peselHmac?: Buffer | null;
}

export async function revealPerson(sql: Sql, entityId: string, input: RevealInput, ev: Evidence): Promise<RevealResult> {
  return sql.begin(async (tx) => {
    const anon = await tx<AnonRow[]>`
      select distinct p.id, p.first_name, p.second_names, p.last_name, p.identity_key
      from public.person p
      join public.relationship r on r.holder_person_id = p.id
      where r.target_entity_id = ${entityId} and p.identity_key like 'anon|%'`;
    const masked = (a: AnonRow) => ({ firstName: a.first_name, secondNames: a.second_names, lastName: a.last_name, peselMasked: peselMaskOf(a.identity_key) });
    let person: FullPerson = input;
    let hits = anon.filter((a) => personMatchesMask(masked(a), person));
    if (hits.length === 0 && input.lastNameAlt) {
      const alt = { ...input, lastName: input.lastNameAlt };
      const altHits = anon.filter((a) => personMatchesMask(masked(a), alt));
      if (altHits.length) { person = alt; hits = altHits; }
    }
    const full: CanonicalPerson = {
      firstName: person.firstName, secondNames: person.secondNames ?? null, lastName: person.lastName,
      pesel: person.pesel ?? null, peselHmac: input.peselHmac ?? null,
    };

    // te same dane osoby (np. drugi podpis) mogły już zostać ujawnione wcześniej
    if (hits.length > 1) {
      // niejednoznaczne wracają w każdym przebiegu; do przeglądu wpisujemy je raz
      const payload = tx.json({ entityId, candidates: hits.map((h) => h.id).sort(), evidence: ev.kind });
      await tx`insert into etl.review_queue (kind, payload)
               select 'person_reveal_ambiguous', ${payload}::jsonb
               where not exists (select 1 from etl.review_queue where kind = 'person_reveal_ambiguous' and payload = ${payload}::jsonb)`;
      return { action: 'ambiguous', personId: null, candidates: hits.map((h) => h.id) };
    }

    const target = await resolvePerson(tx as unknown as Sql, full);
    await addEvidence(tx as unknown as Sql, target.id, entityId, ev);

    if (hits.length === 0) {
      const [linked] = await tx<{ n: number }[]>`
        select count(*)::int n from public.relationship where target_entity_id = ${entityId} and holder_person_id = ${target.id}`;
      return linked!.n > 0 ? { action: 'matched', personId: target.id } : { action: 'unmatched', personId: target.id };
    }

    const a = hits[0]!;
    // powiązania osoby zanonimizowanej przechodzą na osobę z pełnymi danymi;
    // jeśli identyczne aktywne powiązanie już istnieje, kopię usuwamy
    await tx`
      delete from public.relationship r
      where r.holder_person_id = ${a.id} and r.valid_to is null
        and exists (select 1 from public.relationship x
                    where x.holder_person_id = ${target.id} and x.target_entity_id = r.target_entity_id
                      and x.role = r.role and x.source = r.source and x.valid_to is null)`;
    await tx`update public.relationship set holder_person_id = ${target.id} where holder_person_id = ${a.id}`;
    await tx`insert into etl.person_alias (alias_key, person_id, reason)
             values (${a.identity_key}, ${target.id}, ${ev.kind})
             on conflict (alias_key) do update set person_id = excluded.person_id, reason = excluded.reason`;
    await tx`delete from public.person where id = ${a.id}`;
    await tx`insert into public.person_merge (merged_id, into_id, reason) values (${a.id}, ${target.id}, ${'reveal:' + ev.kind})
             on conflict (merged_id) do nothing`;
    return { action: 'merged', personId: target.id, mergedFrom: [a.id] };
  });
}

async function addEvidence(sql: Sql, personId: string, entityId: string, ev: Evidence) {
  await sql`
    insert into public.person_evidence (person_id, source, kind, entity_id, raw_document_id, observed_on, detail)
    values (${personId}, ${ev.source}, ${ev.kind}, ${entityId}, ${ev.rawDocumentId ?? null}, ${ev.observedOn ?? null},
            ${sql.json((ev.detail ?? {}) as never)})
    on conflict (person_id, kind, entity_id, raw_document_id) do nothing`;
}
