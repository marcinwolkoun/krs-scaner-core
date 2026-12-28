-- =====================================================================
-- KRS Scaner :: 1229-0310 :: Powiązania wspólników: inne spółki tej samej osoby
-- Marcin (28.12.2026, „Daj wszystkim zalogowanym”): widzi je każde aktywne konto i właściciel,
-- niezalogowani nie. Wyszukiwarka osób (/osoby) i strona osoby zostają tylko dla właściciela.
--
--  * osoby łączymy wyłącznie po skrócie PESEL; bez numeru w ogłoszeniu powiązań nie podajemy;
--  * punktem wyjścia są wspólnicy, których nazwisko i tak widać na profilu (sprzeciw i wyłącznik
--    shareholder_names działają więc także tutaj);
--  * spółki osobowe pomijamy, bo nazwisk ich wspólników nie publikujemy;
--  * state: now = według aktualnego odpisu KRS, archive = ostatni wpis w MSiG to wpisanie
--    (dzisiejszego stanu nie znamy), past = ostatni wpis to wykreślenie.
-- =====================================================================
set lock_timeout = '3s';

create or replace function etl.shareholder_links(p_krs text) returns json
language plpgsql stable security definer set search_path = public, pg_catalog as $$
begin
return (
  with named as (
    select distinct (i->>'ref')::bigint as ref
    from json_array_elements(public.web_company_shareholders(p_krs)->'items') i
    where i->>'status' = 'named' and i->>'ref' is not null
    limit 50
  ),
  who as (
    select n.ref, e.pesel_hmac, p.id as person_id
    from named n join etl.msig_person_event e on e.id = n.ref
    left join person p on p.pesel_hmac = e.pesel_hmac
    where e.pesel_hmac is not null
  ),
  live as (
    select w.ref, r.target_entity_id as entity_id, r.role::text as role, max(r.valid_from) as d
    from who w join relationship r on r.holder_person_id = w.person_id and r.valid_to is null
    where r.role in ('shareholder', 'board_president', 'board_member', 'supervisory_board', 'proxy', 'liquidator')
    group by 1, 2, 3
  ),
  arch as (
    select distinct on (w.ref, e.krs, e.role) w.ref, e.krs, e.role::text as role, e.op, e.entry_date as d
    from who w join etl.msig_person_event e on e.pesel_hmac = w.pesel_hmac
    order by w.ref, e.krs, e.role, e.entry_date desc nulls last, e.entry_no desc nulls last, (e.op = 'add') desc
  ),
  items as (
    select l.ref, l.entity_id, l.role, 'now' as state, l.d from live l
    union all
    select a.ref, en.id, a.role, case a.op when 'add' then 'archive' else 'past' end, a.d
    from arch a join entity en on en.krs = a.krs
    where not exists (select 1 from live l where l.ref = a.ref and l.entity_id = en.id and l.role = a.role)
  ),
  ranked as (
    select i.*, en.krs, en.name, en.slug, en.status::text as status,
           row_number() over (partition by i.ref order by (i.state = 'now') desc, (i.state = 'archive') desc, i.d desc nulls last, en.name) as rn,
           count(*) over (partition by i.ref) as total
    from items i join entity en on en.id = i.entity_id
    where en.krs is not null and en.legal_form::text not in ('sp_j', 'sp_k', 'sp_p', 'ska')
      and en.krs <> lpad(regexp_replace(p_krs, '\D', '', 'g'), 10, '0')::bpchar
  )
  select coalesce(json_object_agg(ref, j), '{}'::json) from (
    select ref, json_build_object('total', max(total), 'items', json_agg(json_build_object(
        'krs', krs, 'name', name, 'slug', slug, 'status', status, 'role', role, 'state', state, 'date', d) order by rn)) as j
    from ranked where rn <= 40 group by ref) g
);
end $$;
revoke execute on function etl.shareholder_links(text) from public;
comment on function etl.shareholder_links(text) is
  'Rdzeń bez własnej kontroli dostępu: wołają go tylko web_owner_shareholder_links i web_member_shareholder_links.';

create or replace function public.web_owner_shareholder_links(k text, krs text) returns json
language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  if not etl.owner_key_ok(k) then raise exception 'brak dostępu' using errcode = '42501'; end if;
  return etl.shareholder_links(krs);
end $$;
revoke execute on function public.web_owner_shareholder_links(text, text) from public;
grant execute on function public.web_owner_shareholder_links(text, text) to anon, authenticated, service_role;

-- etl.is_member(): migracja 20261229040000 (konta). Do jej wgrania funkcja kończy się błędem, więc niczego nie ujawnia.
create or replace function public.web_member_shareholder_links(krs text) returns json
language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  if not etl.is_member() then raise exception 'brak dostępu' using errcode = '42501'; end if;
  return etl.shareholder_links(krs);
end $$;
revoke execute on function public.web_member_shareholder_links(text) from public, anon;
grant execute on function public.web_member_shareholder_links(text) to authenticated, service_role;
