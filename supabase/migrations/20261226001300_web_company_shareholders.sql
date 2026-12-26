-- =====================================================================
-- KRS Scaner :: 1226-1300 :: Wspólnicy – osoby fizyczne na profilu spółki
-- Marcin (26.12.2026, karta w wątku projektu): imiona i nazwiska wspólników
-- mają być widoczne na stronie testowej dla każdego, kto zna link.
-- Decyzja dotyczy TYLKO wspólników (rola shareholder) na profilu jednej spółki;
-- person_visibility (organy, graf, wyszukiwarka) zostaje bez zmian.
--
-- Zasady:
--  * pełne nazwisko tylko wtedy, gdy znamy jego źródło (wpis w MSiG dopasowany
--    do zamaskowanej osoby z API KRS) – zwracamy numer i datę Monitora oraz datę wpisu;
--  * dane zamaskowane przez API KRS zwracamy jako 'masked' bez maski (nie odgadujemy);
--  * nigdy: PESEL ani jego skrót, data/rok urodzenia, adresy, obywatelstwo;
--  * etl.person_suppression ukrywa osobę (sprzeciw, art. 21 RODO) bez usuwania danych;
--  * wyłącznik: update etl.app_setting set value = 'none' where key = 'shareholder_names'.
-- =====================================================================

set lock_timeout = '3s';

create table etl.person_suppression (
  id            bigint generated always as identity primary key,
  person_id     uuid,          -- bez FK: ukrycie ma przetrwać usunięcie i ponowne utworzenie osoby przez ETL
  identity_key  text,
  pesel_hmac    bytea,
  reason        text not null default 'sprzeciw',
  note          text,
  created_at    timestamptz not null default now(),
  check (person_id is not null or identity_key is not null or pesel_hmac is not null)
);
create index person_suppression_person on etl.person_suppression (person_id);
create index person_suppression_identity on etl.person_suppression (identity_key);
create index person_suppression_pesel on etl.person_suppression (pesel_hmac);
comment on table etl.person_suppression is
  'Osoby ukryte na stronie (sprzeciw). Dodanie: insert into etl.person_suppression (person_id, identity_key, pesel_hmac, note) select id, identity_key, pesel_hmac, ''...'' from public.person where id = ...';

insert into etl.app_setting (key, value) values ('shareholder_names', 'public')
on conflict (key) do nothing;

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
         ev.observed_on, mi.issue_no, mi.issue_date, me.entry_no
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
      'source', case when status = 'named' then json_build_object(
                  'monitor', issue_no, 'monitorDate', issue_date, 'entryNo', entry_no, 'entryDate', observed_on,
                  'peselMatch', identity_confidence >= 1) end)
    order by ownership_pct desc nulls last, shares_value desc nulls last, status, last_name)
    from y), '[]'::json)));
end $$;
revoke execute on function public.web_company_shareholders(text) from public;
grant execute on function public.web_company_shareholders(text) to anon, authenticated, service_role;
comment on function public.web_company_shareholders(text) is
  'Wspólnicy-osoby fizyczne jednej spółki dla profilu (bez PESEL, dat urodzenia, adresów). Wg etl.app_setting shareholder_names i etl.person_suppression. Nie używać w sitemap, API, eksportach, MCP ani PDF.';
