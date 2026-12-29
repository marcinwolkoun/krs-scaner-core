/**
 * Zapis zdarzeń osób z MSiG i ujawnianie na ich podstawie osób
 * zanonimizowanych w API KRS. PESEL zamieniamy od razu na HMAC.
 */
import { proxyKind, safeFunction } from '../connectors/krs/titles.js';
import type { Sql } from '../loaders/db.js';
import { peselHmac } from '../loaders/identity.js';
import type { MsigIssueMeta } from '../connectors/msig/client.js';
import type { MsigIssueParse } from './msig.js';
import { revealPerson } from './reveal.js';

export async function saveMsigIssue(sql: Sql, meta: MsigIssueMeta, parsed: MsigIssueParse, opts: { sha256?: Buffer; storagePath?: string } = {}) {
  return sql.begin(async (tx) => {
    await tx`
      insert into etl.msig_issue (source_id, issue_no, issue_date, storage_path, sha256, parsed_at, entries, person_events, parse_warnings)
      values (${meta.id}, ${meta.number}, ${meta.date}, ${opts.storagePath ?? null}, ${opts.sha256 ?? null}, now(),
              ${parsed.entries}, ${parsed.events.length}, ${tx.json(parsed.warnings)})
      on conflict (source_id) do update set parsed_at = now(), entries = excluded.entries,
        person_events = excluded.person_events, parse_warnings = excluded.parse_warnings,
        sha256 = coalesce(excluded.sha256, etl.msig_issue.sha256), storage_path = coalesce(excluded.storage_path, etl.msig_issue.storage_path)`;
    await tx`delete from etl.msig_person_event where issue_id = ${meta.id}`;
    const rows = parsed.events.map((e) => ({
      issue_id: meta.id, position: e.position, krs: e.krs, entry_no: e.entryNo, entry_date: e.entryDate, op: e.op, role: e.role,
      function_title: e.functionTitle, first_name: e.firstName, second_names: e.secondNames, last_name: e.lastName,
      last_name_alt: e.lastNameAlt, pesel_hmac: e.pesel ? peselHmac(e.pesel) : null,
      pesel_first_digit: e.pesel ? Number(e.pesel[0]) : null,
    }));
    for (let i = 0; i < rows.length; i += 500) {
      await tx`insert into etl.msig_person_event ${tx(rows.slice(i, i + 500))} on conflict do nothing`;
    }
    return rows.length;
  });
}

interface CurrentRow {
  id: number; krs: string; entity_id: string; role: string; first_name: string; second_names: string | null;
  last_name: string; last_name_alt: string | null; pesel_hmac: Buffer | null; pesel_first_digit: number | null;
  entry_date: string | null; function_title: string | null;
}

/**
 * Dla spółek w bazie: osoby, których ostatnie zdarzenie w MSiG to wpis (add),
 * dopasowuje do osób zanonimizowanych z API KRS (revealPerson).
 */
export async function revealFromMsig(sql: Sql, opts: { krs?: string; skipShareholders?: boolean; limit?: number; maxMinutes?: number; concurrency?: number } = {}) {
  const rows = await sql<CurrentRow[]>`
    with ranked as (
      select e.*, row_number() over (
               partition by e.krs, e.role, coalesce(encode(e.pesel_hmac, 'hex'), e.first_name || '|' || e.last_name)
               order by e.entry_date desc nulls last, e.entry_no desc nulls last, (e.op = 'remove') desc) as rn
      from etl.msig_person_event e
      where ${opts.krs ? sql`e.krs = ${opts.krs}` : sql`true`}
    )
    select r.id, r.krs, en.id as entity_id, r.role::text, r.first_name, r.second_names, r.last_name, r.last_name_alt,
           r.pesel_hmac, r.pesel_first_digit, r.entry_date::text, r.function_title
    from ranked r
    join public.entity en on en.krs = r.krs
    where r.rn = 1 and r.op = 'add' and r.revealed_at is null ${opts.skipShareholders ? sql`and r.role <> 'shareholder'` : sql``}
    -- partiami (limit): najpierw wspólnicy, a w obrębie grupy losowo, żeby niedopasowane osoby nie blokowały reszty w kolejnych przebiegach
    order by ${opts.limit ? sql`(r.role = 'shareholder') desc, random()` : sql`r.krs`}
    ${opts.limit ? sql`limit ${opts.limit}` : sql``}`;
  const stats: Record<string, number> = {};
  const deadline = opts.maxMinutes ? Date.now() + opts.maxMinutes * 60_000 : Infinity;
  const work = [...rows];
  const worker = async () => {
    for (let r = work.shift(); r && Date.now() < deadline; r = work.shift()) {
      const res = await revealPerson(sql, r.entity_id, {
        firstName: r.first_name, secondNames: r.second_names, lastName: r.last_name, lastNameAlt: r.last_name_alt,
        peselHmac: r.pesel_hmac, peselFirstDigit: r.pesel_first_digit,
      }, { kind: 'msig_entry', source: 'msig', observedOn: r.entry_date, detail: { role: r.role, functionTitle: r.role === 'proxy' ? proxyKind(r.function_title) : safeFunction(r.function_title), msigEventId: r.id } }).catch((e: { code?: string }) => {
        // krok działa równolegle z zapisem odpisów: zakleszczoną osobę bierze następny przebieg
        if (e.code === '40P01' || e.code === '23505') return { action: 'conflict', personId: null } as const;
        throw e;
      });
      stats[res.action] = (stats[res.action] ?? 0) + 1;
      if (res.personId) await sql`update etl.msig_person_event set person_id = ${res.personId}, revealed_at = now() where id = ${r.id}`;
    }
  };
  // kilka osób naraz, bo każda to kilka rund do odległej bazy
  await Promise.all(Array.from({ length: opts.concurrency ?? 1 }, worker));
  return stats;
}
