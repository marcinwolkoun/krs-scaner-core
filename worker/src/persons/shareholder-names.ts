/**
 * Nazwiska wspólników dla całej bazy: z archiwum MSiG zapisujemy tylko wspólników (na stronie nie ma
 * innych osób, a wszystkie role zajęłyby ok. 2 GB) i dopasowujemy ich partiami do osób zamaskowanych
 * w API KRS. Reguły maski są te same co w mask.ts, ale dopasowanie musi być jednoznaczne z obu stron:
 * dwie osoby z archiwum pasujące do jednej maski zostają zamaskowane.
 */
import type { Sql } from '../loaders/db.js';
import { peselHmac } from '../loaders/identity.js';
import type { MsigIssueMeta } from '../connectors/msig/client.js';
import type { MsigIssueParse } from './msig.js';

/**
 * Numery KRS, o których wiemy, że aktualnego odpisu nie ma (wykreślone albo nigdy nienadane).
 * Pozostałe są w bazie albo dopiero zostaną wczytane, więc ich wspólnicy się przydadzą.
 */
export async function deadKrs(sql: Sql): Promise<Set<string>> {
  const rows = await sql<{ krs: string }[]>`
    select q.krs from etl.krs_queue q
    where q.done_at is not null and not exists (select 1 from public.entity e where e.krs = q.krs)`;
  return new Set(rows.map((r) => r.krs));
}

/** Dopisuje wspólników z numeru MSiG; zdarzeń zapisanych wcześniej nie rusza. Zwraca liczbę nowych. */
export async function saveShareholders(sql: Sql, meta: MsigIssueMeta, parsed: MsigIssueParse, dead: Set<string>): Promise<number> {
  const rows = parsed.events.filter((e) => e.role === 'shareholder' && !dead.has(e.krs)).map((e) => ({
    issue_id: meta.id, position: e.position, krs: e.krs, entry_no: e.entryNo, entry_date: e.entryDate, op: e.op, role: e.role,
    first_name: e.firstName, second_names: e.secondNames, last_name: e.lastName, last_name_alt: e.lastNameAlt,
    pesel_hmac: e.pesel ? peselHmac(e.pesel) : null, pesel_first_digit: e.pesel ? Number(e.pesel[0]) : null,
  }));
  return sql.begin(async (tx) => {
    await tx`insert into etl.msig_issue (source_id, issue_no, issue_date, parsed_at, entries, person_events, parse_warnings)
             values (${meta.id}, ${meta.number}, ${meta.date}, now(), ${parsed.entries}, ${rows.length}, ${tx.json(parsed.warnings.slice(0, 20))})
             on conflict (source_id) do nothing`;
    let n = 0;
    for (let i = 0; i < rows.length; i += 500) {
      n += (await tx`insert into etl.msig_person_event ${tx(rows.slice(i, i + 500))} on conflict do nothing`).count;
    }
    return n;
  });
}

export interface NameStats { companies: number; people: number; named: number; joined: number; passes: number; conflicts: number }

const CURSOR = 'msig-names';

/**
 * Dopasowuje partiami po `batch` spółek, od miejsca, w którym skończył poprzedni przebieg.
 * Kończy po przejściu całej bazy albo po `maxMinutes`.
 */
export async function nameShareholders(sql: Sql, opts: { batch?: number; maxMinutes?: number; krs?: string[] } = {}): Promise<NameStats> {
  const stats: NameStats = { companies: 0, people: 0, named: 0, joined: 0, passes: 0, conflicts: 0 };
  if (opts.krs) { add(stats, await nameBatch(sql, opts.krs)); return stats; }
  const batch = opts.batch ?? 500;
  const deadline = Date.now() + (opts.maxMinutes ?? 60) * 60_000;
  const [c] = await sql<{ position: string }[]>`select position::text from etl.backfill_cursor where name = ${CURSOR}`;
  let at = String(c?.position ?? 0).padStart(10, '0');
  const start = at;
  while (Date.now() < deadline) {
    // drugi odcinek (od początku bazy) kończy się tam, gdzie zaczęliśmy
    const upTo = stats.passes ? start : '9999999999';
    const krs = (await sql<{ krs: string }[]>`
      select distinct krs from etl.msig_person_event
      where role = 'shareholder' and op = 'add' and revealed_at is null and krs > ${at}::bpchar and krs <= ${upTo}::bpchar
      order by krs limit ${batch}`).map((r) => r.krs);
    if (krs.length) {
      try { add(stats, await nameBatch(sql, krs)); } catch (e) {
        // równolegle zapisują się odpisy z KRS: zakleszczoną partię bierze następne przejście
        if (!['40P01', '23505', '23503'].includes((e as { code?: string }).code ?? '')) throw e;
        stats.conflicts++;
      }
      at = krs.at(-1)!;
    }
    const end = krs.length < batch;
    if (end && !stats.passes) at = '0000000000';
    await sql`insert into etl.backfill_cursor (name, position) values (${CURSOR}, ${Number(at)})
              on conflict (name) do update set position = excluded.position, updated_at = now()`;
    if (end && (stats.passes++ || start === '0000000000')) break;
  }
  return stats;
}

function add(s: NameStats, r: Omit<NameStats, 'passes' | 'conflicts'>) {
  s.companies += r.companies; s.people += r.people; s.named += r.named; s.joined += r.joined;
}

/** Słowa rozdzielone jedną spacją, wielkimi literami; myślnik liczy się jak spacja (jak parts() w mask.ts). */
const NORM = (col: string) => `trim(regexp_replace(upper(${col}), '[\\s-]+', ' ', 'g'))`;
/** Maska „K*******” jako wzorzec LIKE; równa liczba spacji pilnuje, żeby gwiazdka nie zastąpiła odstępu. */
const FITS = (mask: string, full: string) =>
  `(${full} like replace(${mask}, '*', '_') and length(${full}) - length(replace(${full}, ' ', '')) = length(${mask}) - length(replace(${mask}, ' ', '')))`;

async function nameBatch(sql: Sql, krs: string[]) {
  return sql.begin(async (tx) => {
    // ostatnie zdarzenie każdej osoby; zmiana udziałów to w jednym wpisie „wykreślić” i „wpisać”, więc wpisanie ma pierwszeństwo
    await tx.unsafe(`
      create temp table nm_match on commit drop as
      with last_event as (
        select distinct on (e.krs, coalesce(encode(e.pesel_hmac, 'hex'), e.first_name || '|' || e.last_name))
               e.id, e.krs, coalesce(encode(e.pesel_hmac, 'hex'), e.first_name || '|' || e.last_name) as who,
               e.op, e.revealed_at, e.first_name, e.second_names, e.last_name, e.last_name_alt, e.pesel_hmac, e.pesel_first_digit, e.entry_date
        from etl.msig_person_event e
        where e.role = 'shareholder' and e.krs = any($1::bpchar[])
        order by e.krs, coalesce(encode(e.pesel_hmac, 'hex'), e.first_name || '|' || e.last_name),
                 e.entry_date desc nulls last, e.entry_no desc nulls last, (e.op = 'add') desc, e.id desc
      ), ev as (
        select l.*, en.id as entity_id, ${NORM('l.first_name')} as f, ${NORM('l.second_names')} as s,
               ${NORM('l.last_name')} as l1, ${NORM('l.last_name_alt')} as l2
        from last_event l join public.entity en on en.krs = l.krs
        where l.op = 'add' and l.revealed_at is null
      ), anon as (
        select distinct p.id as anon_id, p.identity_key as anon_key, r.target_entity_id as entity_id,
               ${NORM('p.first_name')} as f, ${NORM('p.second_names')} as s, ${NORM('p.last_name')} as l,
               substring(p.identity_key from '\\|(\\d)\\*+$') as digit
        from public.relationship r join public.person p on p.id = r.holder_person_id
        where r.target_entity_id in (select entity_id from ev) and r.role = 'shareholder' and r.valid_to is null
          and p.identity_key like 'anon|%'
      ), hit as (
        select ev.*, a.anon_id, a.anon_key, ${FITS('a.l', 'ev.l1')} as main
        from ev join anon a on a.entity_id = ev.entity_id
          and ${FITS('a.f', 'ev.f')}
          and (coalesce(a.s, '') = '' or coalesce(ev.s, '') = '' or ${FITS('a.s', 'ev.s')})
          and (a.digit is null or ev.pesel_first_digit is null or a.digit = ev.pesel_first_digit::text)
          and (${FITS('a.l', 'ev.l1')} or coalesce(${FITS('a.l', 'ev.l2')}, false))
      ), best as (
        select * from (select hit.*, bool_or(main) over (partition by krs, who) as any_main from hit) h where main or not any_main
      ), uniq as (
        select * from (select best.*, count(*) over (partition by krs, who) as n1, count(*) over (partition by anon_id) as n2 from best) b
        where n1 = 1 and n2 = 1
      )
      select u.id as event_id, u.entity_id, u.krs, u.anon_id, u.anon_key, u.first_name, u.second_names,
             case when u.main then u.last_name else u.last_name_alt end as last_name, u.pesel_hmac, u.entry_date,
             coalesce(c.id, case when u.pesel_hmac is null then u.anon_id
                                 else first_value(u.anon_id) over (partition by u.pesel_hmac order by u.anon_id) end) as keep_id,
             c.id is not null as known
      from uniq u left join public.person c on c.pesel_hmac = u.pesel_hmac`, [krs]);
    // klucz zamaskowany prowadzi odtąd do osoby z nazwiskiem, więc następny odpis z KRS nie utworzy jej od nowa
    await tx`insert into etl.person_alias (alias_key, person_id, reason)
             select anon_key, keep_id, 'msig_entry' from nm_match on conflict (alias_key) do update set person_id = excluded.person_id, reason = excluded.reason`;
    const named = await tx`
      update public.person p set first_name = m.first_name, second_names = m.second_names, last_name = m.last_name, pesel_hmac = m.pesel_hmac,
             identity_key = 'msig|' || m.krs || '|' || m.event_id, identity_confidence = case when m.pesel_hmac is null then 0.6 else 1 end
      from nm_match m where p.id = m.keep_id and m.keep_id = m.anon_id and not m.known`;
    // ta sama osoba (skrót PESEL) w kilku spółkach: powiązania przechodzą na jeden rekord
    await tx`delete from public.relationship r using nm_match m
             where r.holder_person_id = m.anon_id and m.keep_id <> m.anon_id and r.valid_to is null
               and exists (select 1 from public.relationship x where x.holder_person_id = m.keep_id and x.target_entity_id = r.target_entity_id
                             and x.role = r.role and x.source = r.source and x.valid_to is null)`;
    await tx`update public.relationship r set holder_person_id = m.keep_id from nm_match m
             where r.holder_person_id = m.anon_id and m.keep_id <> m.anon_id`;
    await tx`insert into public.person_merge (merged_id, into_id, reason)
             select anon_id, keep_id, 'reveal:msig_entry' from nm_match where keep_id <> anon_id on conflict (merged_id) do nothing`;
    const joined = await tx`delete from public.person p using nm_match m where p.id = m.anon_id and m.keep_id <> m.anon_id`;
    await tx`insert into public.person_evidence (person_id, source, kind, entity_id, observed_on, detail)
             select keep_id, 'msig', 'msig_entry', entity_id, entry_date, jsonb_build_object('role', 'shareholder', 'msigEventId', event_id)
             from nm_match on conflict (person_id, kind, entity_id, raw_document_id) do nothing`;
    const done = await tx`update etl.msig_person_event e set person_id = m.keep_id, revealed_at = now() from nm_match m where e.id = m.event_id`;
    return { companies: krs.length, people: done.count, named: named.count, joined: joined.count };
  });
}
