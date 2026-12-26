-- =====================================================================
-- KRS Scaner :: 1226-1400 :: Wyszukiwanie osób i strona osoby – tylko dla właściciela
-- Marcin (26.12.2026, karta „Tak, tylko dla mnie”): szukanie po nazwisku i lista
-- spółek osoby mają być dostępne wyłącznie po jego zalogowaniu.
--
-- Dostęp: każda funkcja wymaga klucza właściciela. W bazie jest tylko jego skrót
-- SHA-256 (etl.app_setting 'owner_key_sha256', ustawiany poza repozytorium);
-- bez poprawnego klucza funkcje zwracają błąd 42501, więc publiczny klucz bazy
-- (anon) niczego nie odczyta. Nowy klucz = nowy skrót w app_setting (stare logowania wygasają).
--
-- Dane: zdarzenia osób z archiwum MSiG (etl.msig_person_event, do listopada 2025),
-- wszystkie role. Osoby łączone po pesel_hmac; bez skrótu – osobno dla każdej spółki.
-- Nigdy nie zwracamy PESEL ani jego skrótu, dat urodzenia ani adresów.
-- Osoba w wynikach ma identyfikator = id jednego z jej zdarzeń (ref).
-- =====================================================================

set lock_timeout = '3s';

create or replace function etl.owner_key_ok(k text) returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select coalesce(length(k) >= 24 and exists (
    select 1 from etl.app_setting s
    where s.key = 'owner_key_sha256' and s.value = encode(sha256(convert_to(k, 'UTF8')), 'hex')), false);
$$;
revoke execute on function etl.owner_key_ok(text) from public;

-- Sprawdzenie klucza przy logowaniu.
create or replace function public.web_owner_check(k text) returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select etl.owner_key_ok(k);
$$;
revoke execute on function public.web_owner_check(text) from public;
grant execute on function public.web_owner_check(text) to anon, authenticated, service_role;

-- Szukanie osób: każde słowo zapytania musi pasować do początku imienia lub nazwiska.
create or replace function public.web_owner_person_search(k text, q text)
returns json
language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare
  words text[];
begin
  if not etl.owner_key_ok(k) then
    raise exception 'brak dostępu' using errcode = '42501';
  end if;
  words := array(select w from unnest(regexp_split_to_array(upper(trim(coalesce(q, ''))), '[\s,]+')) w
                 where length(w) >= 2 limit 4);
  if coalesce(array_length(words, 1), 0) = 0 then
    return json_build_object('items', '[]'::json, 'more', false);
  end if;
  return (
    with hits as (
      select e.id, e.krs, e.role, e.entry_date, e.first_name, e.last_name,
             coalesce(encode(e.pesel_hmac, 'hex'), 'n|' || e.first_name || '|' || e.last_name || '|' || e.krs) as pk
      from etl.msig_person_event e
      where not exists (select 1 from unnest(words) w
                        where not (upper(e.last_name) like w || '%' or upper(e.first_name) like w || '%'
                                   or upper(coalesce(e.last_name_alt, '')) like w || '%'
                                   or upper(e.last_name) like '%-' || w || '%'))
    ),
    g as (
      select min(id) as ref,
             (array_agg(initcap(first_name) || ' ' || initcap(last_name) order by entry_date desc nulls last))[1] as name,
             count(distinct krs) as companies,
             array_agg(distinct role::text) as roles,
             min(entry_date) as first_date, max(entry_date) as last_date
      from hits group by pk
    ),
    top as (select * from g order by companies desc, name, ref limit 101)
    select json_build_object(
      'more', (select count(*) > 100 from top),
      'items', coalesce((select json_agg(json_build_object(
          'ref', ref, 'name', name, 'companies', companies, 'roles', roles,
          'firstDate', first_date, 'lastDate', last_date) order by companies desc, name, ref)
        from (select * from top order by companies desc, name, ref limit 100) t), '[]'::json))
  );
end $$;
revoke execute on function public.web_owner_person_search(text, text) from public;
grant execute on function public.web_owner_person_search(text, text) to anon, authenticated, service_role;

-- Strona osoby: wszystkie spółki i role z archiwum MSiG; dla każdej pary spółka+rola
-- ostatnie zdarzenie (wpis/wykreślenie) z numerem i datą Monitora.
create or replace function public.web_owner_person(k text, ref bigint)
returns json
language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare
  v etl.msig_person_event%rowtype;
begin
  if not etl.owner_key_ok(k) then
    raise exception 'brak dostępu' using errcode = '42501';
  end if;
  select * into v from etl.msig_person_event where id = ref;
  if not found then return null; end if;
  return (
    with ev as (
      select e.* from etl.msig_person_event e
      where (v.pesel_hmac is not null and e.pesel_hmac = v.pesel_hmac)
         or (v.pesel_hmac is null and e.pesel_hmac is null and e.krs = v.krs
             and e.first_name = v.first_name and e.last_name = v.last_name)
    ),
    ranked as (
      select ev.*, row_number() over (partition by ev.krs, ev.role
                                      order by ev.entry_date desc nulls last, ev.entry_no desc nulls last, (ev.op = 'remove') desc) as rn,
             min(ev.entry_date) filter (where ev.op = 'add') over (partition by ev.krs, ev.role) as first_add
      from ev
    ),
    cur as (
      select r.*, mi.issue_no, mi.issue_date, en.name as company, en.slug, en.status::text as company_status
      from ranked r
      left join etl.msig_issue mi on mi.source_id = r.issue_id
      left join entity en on en.krs = r.krs
      where r.rn = 1
    )
    select json_build_object(
      'name', (select initcap(first_name) || ' ' || initcap(last_name) from ev order by entry_date desc nulls last limit 1),
      'names', (select json_agg(distinct initcap(first_name) || ' ' || initcap(last_name)) from ev),
      'linkedByPesel', v.pesel_hmac is not null,
      'archiveEnd', (select max(entry_date) from etl.msig_person_event),
      'items', coalesce((select json_agg(json_build_object(
          'krs', krs, 'company', company, 'slug', slug, 'companyStatus', company_status,
          'role', role, 'functionTitle', function_title,
          'current', op = 'add', 'since', first_add, 'date', entry_date,
          'monitor', issue_no, 'monitorDate', issue_date)
        order by (op = 'add') desc, entry_date desc nulls last) from cur), '[]'::json)
    )
  );
end $$;
revoke execute on function public.web_owner_person(text, bigint) from public;
grant execute on function public.web_owner_person(text, bigint) to anon, authenticated, service_role;

-- Profil spółki: odnośnik do strony osoby (tylko dla zalogowanego właściciela, filtrowane w Workerze).
create or replace function public.web_company_shareholders(krs text)
returns json
language plpgsql stable security definer set search_path = public, pg_catalog as $$
begin
return (
with
setting as (select coalesce((select value from etl.app_setting where key = 'shareholder_names'), 'none') as v),
ent as (
  select e.id from entity e
  where e.krs = lpad(regexp_replace(web_company_shareholders.krs, '\D', '', 'g'), 10, '0')::bpchar
  limit 1
),
rel as (
  select r.holder_person_id as pid, r.ownership_pct, r.shares_value, r.shares_count, r.valid_from, r.updated_at
  from relationship r
  where r.target_entity_id = (select id from ent)
    and r.role = 'shareholder' and r.valid_to is null and r.holder_person_id is not null
  limit 300
),
x as (
  select rel.*, p.first_name, p.last_name, p.identity_confidence,
         (p.data_origin <> 'registry' or p.identity_key like 'anon|%'
          or p.first_name like '%*%' or p.last_name like '%*%') as masked,
         -- ukrycie przetrwa scalenie osób (msig.reveal): po id, id scalonych w tę osobę, kluczu i skrócie PESEL
         exists (select 1 from etl.person_suppression s
                 where s.person_id = p.id
                    or s.identity_key = p.identity_key
                    or (s.pesel_hmac is not null and s.pesel_hmac = p.pesel_hmac)
                    or s.person_id in (select m.merged_id from person_merge m where m.into_id = p.id)
                    or s.identity_key in (select a.alias_key from etl.person_alias a where a.person_id = p.id)) as hidden,
         ev.observed_on, mi.issue_no, mi.issue_date, me.entry_no, me.id as event_id
  from rel
  join person p on p.id = rel.pid
  left join lateral (
    select pe.observed_on, pe.detail from person_evidence pe
    where pe.person_id = p.id and pe.entity_id = (select id from ent) and pe.kind = 'msig_entry'
    order by pe.observed_on desc nulls last limit 1) ev on true
  left join etl.msig_person_event me on me.id = (ev.detail->>'msigEventId')::bigint
  left join etl.msig_issue mi on mi.source_id = me.issue_id
),
y as (
  select x.*,
         case when (select v from setting) <> 'public' then 'withheld'
              when hidden then 'hidden'
              when masked or issue_no is null then 'masked'
              else 'named' end as status
  from x
)
select json_build_object(
  'mode', (select v from setting),
  'asOf', (select max(updated_at)::date from y),
  'items', coalesce((select json_agg(json_build_object(
      'status', status,
      'name', case when status = 'named' then initcap(first_name) || ' ' || initcap(last_name) end,
      'ownershipPct', ownership_pct,
      'sharesValue', shares_value,
      'sharesCount', shares_count,
      'since', valid_from,
      -- id zdarzenia MSiG = adres strony osoby dla właściciela (strona usuwa je u niezalogowanych)
      'ref', case when status = 'named' then event_id end,
      'source', case when status = 'named' then json_build_object(
                  'monitor', issue_no, 'monitorDate', issue_date, 'entryNo', entry_no, 'entryDate', observed_on,
                  'peselMatch', identity_confidence >= 1) end)
    order by ownership_pct desc nulls last, shares_value desc nulls last, status, last_name)
    from y), '[]'::json)));
end $$;
