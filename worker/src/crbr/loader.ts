/** Zapis odpowiedzi CRBR partiami. PESEL zamieniamy na HMAC, dat urodzenia i zgłaszających nie zapisujemy. */
import type { Sql } from '../loaders/db.js';
import { peselHmac } from '../loaders/identity.js';
import type { CrbrAnswer } from './api.js';

/** Najpierw podmioty jeszcze niesprawdzone (nowe dopiero 30 dni po wpisie, bo zgłoszenie składa się po rejestracji),
 * potem sprawdzone dawniej niż `refreshDays` dni temu. Oddziały firm zagranicznych nie podlegają zgłoszeniu. */
export async function crbrTodo(sql: Sql, limit: number, refreshDays = 90): Promise<string[]> {
  const fresh = await sql<{ krs: string }[]>`
    select e.krs from public.entity e
    where e.krs is not null and e.legal_form <> 'foreign_branch'
      and coalesce(e.registered_at, '2000-01-01') < current_date - 30
      and not exists (select 1 from etl.crbr_company c where c.krs = e.krs)
    order by (e.legal_form = 'other'), e.krs desc limit ${limit}`;
  const old = fresh.length >= limit ? [] : await sql<{ krs: string }[]>`
    select krs from etl.crbr_company where checked_at < current_date - ${refreshDays}::int
    order by checked_at limit ${limit - fresh.length}`;
  return [...fresh, ...old].map((r) => r.krs);
}

export async function saveCrbr(sql: Sql, rows: { krs: string; answer: CrbrAnswer }[]): Promise<number> {
  if (!rows.length) return 0;
  const companies = rows.map(({ krs, answer: a }) => ({ krs, found: a.found, reported_on: a.reportedOn, corrected: a.corrected, disputed: a.disputed }));
  const people = rows.flatMap(({ krs, answer }) => answer.beneficiaries.map((b, pos) => ({
    krs, pos, first_name: b.firstName, second_names: b.secondNames, last_name: b.lastName, is_group: b.isGroup,
    pesel_hmac: b.pesel ? peselHmac(b.pesel).toString('hex') : null, citizenship: b.citizenship, residence: b.residence, rights: b.rights,
  })));
  const dict = [...new Map(rows.flatMap((r) => r.answer.dict).map((d) => [`${d[0]}|${d[1]}`, { kind: d[0], code: d[1], label: d[2] }])).values()];
  await sql.begin(async (tx) => {
    await tx`
      insert into etl.crbr_company (krs, found, reported_on, corrected, disputed)
      select krs, found, reported_on, corrected, disputed
      from jsonb_to_recordset(${tx.json(companies)}) x(krs text, found boolean, reported_on date, corrected boolean, disputed boolean)
      on conflict (krs) do update set checked_at = current_date, found = excluded.found, reported_on = excluded.reported_on,
        corrected = excluded.corrected, disputed = excluded.disputed`;
    await tx`delete from etl.crbr_beneficiary where krs in ${tx(rows.map((r) => r.krs))}`;
    if (people.length) await tx`
      insert into etl.crbr_beneficiary (krs, pos, first_name, second_names, last_name, is_group, pesel_hmac, citizenship, residence, rights)
      select krs, pos, first_name, second_names, last_name, is_group, decode(pesel_hmac, 'hex'), citizenship, residence, rights
      from jsonb_to_recordset(${tx.json(people as never)}) x(krs text, pos smallint, first_name text, second_names text, last_name text,
        is_group boolean, pesel_hmac text, citizenship text[], residence text, rights jsonb)`;
    if (dict.length) await tx`
      insert into etl.crbr_dict (kind, code, label)
      select kind, code, label from jsonb_to_recordset(${tx.json(dict)}) x(kind text, code text, label text)
      on conflict (kind, code) do nothing`;
  });
  return people.length;
}
