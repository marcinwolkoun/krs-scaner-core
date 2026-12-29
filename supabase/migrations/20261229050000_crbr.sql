-- =====================================================================
-- KRS Scaner :: 1229-0500 :: Beneficjenci rzeczywiści z CRBR (oficjalne API Ministerstwa Finansów)
-- Marcin (26.12.2026): „działaj z całą bazą”, podgląd TYLKO dla niego po zalogowaniu.
--
--  * osobne, zwarte tabele w schemacie etl: nic z CRBR nie trafia do public.person ani relationship,
--    więc dane nie pojawią się na stronie, w wyszukiwarce, grafie ani eksportach;
--  * PESEL wyłącznie jako HMAC (jak w MSiG), bez dat urodzenia i bez osób zgłaszających;
--  * jedyny odczyt: web_owner_beneficiaries z kluczem właściciela.
-- =====================================================================
set lock_timeout = '3s';

create table if not exists etl.crbr_company (
  krs          char(10) primary key,
  checked_at   date not null default current_date,
  found        boolean not null,
  reported_on  date,                       -- od kiedy prezentowane jest zgłoszenie
  corrected    boolean not null default false,
  disputed     boolean not null default false -- zgłoszona rozbieżność albo postępowanie
);
create table if not exists etl.crbr_beneficiary (
  krs          char(10) not null references etl.crbr_company(krs) on delete cascade,
  pos          smallint not null,
  first_name   text,
  second_names text,
  last_name    text not null,              -- przy beneficjencie grupowym: nazwa grupy
  is_group     boolean not null default false,
  pesel_hmac   bytea,
  citizenship  text[],
  residence    text,
  rights       jsonb not null default '[]',-- [{t:'direct',c,u,n}|{t:'indirect',o}|{t:'other',c,o}], kody w etl.crbr_dict
  primary key (krs, pos)
);
create table if not exists etl.crbr_dict (
  kind text not null, code text not null, label text not null, primary key (kind, code)
);
alter table etl.crbr_company enable row level security;
alter table etl.crbr_beneficiary enable row level security;
alter table etl.crbr_dict enable row level security;
revoke all on etl.crbr_company, etl.crbr_beneficiary, etl.crbr_dict from public, anon, authenticated;
grant select, insert, update, delete on etl.crbr_company, etl.crbr_beneficiary, etl.crbr_dict to etl_worker;

create or replace function public.web_owner_beneficiaries(k text, krs text) returns json
language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  v_krs char(10) := lpad(regexp_replace(web_owner_beneficiaries.krs, '\D', '', 'g'), 10, '0');
begin
  if not etl.owner_key_ok(k) then raise exception 'brak dostępu' using errcode = '42501'; end if;
  return (
    select json_build_object(
      'checkedAt', c.checked_at, 'found', c.found, 'reportedOn', c.reported_on,
      'corrected', c.corrected, 'disputed', c.disputed,
      'items', coalesce((
        select json_agg(json_build_object(
          'name', case when hidden then null when b.is_group then b.last_name
                       else concat_ws(' ', b.first_name, b.second_names, b.last_name) end,
          'hidden', hidden, 'group', b.is_group,
          'citizenship', b.citizenship, 'residence', b.residence,
          'rights', case when hidden then '[]'::json else (
            select coalesce(json_agg(json_build_object(
              'type', r->>'t', 'amount', r->'n',
              'label', (select d.label from etl.crbr_dict d where d.kind = r->>'t' and d.code = r->>'c'),
              'unit', (select d.label from etl.crbr_dict d where d.kind = 'unit' and d.code = r->>'u'),
              'text', r->>'o') order by i), '[]'::json)
            from jsonb_array_elements(b.rights) with ordinality x(r, i)) end) order by b.pos)
        from etl.crbr_beneficiary b
        cross join lateral (select b.pesel_hmac is not null and exists (
          select 1 from etl.person_suppression s where s.pesel_hmac = b.pesel_hmac) as hidden) h
        where b.krs = c.krs), '[]'::json))
    from etl.crbr_company c where c.krs = v_krs);
end $$;
revoke execute on function public.web_owner_beneficiaries(text, text) from public;
grant execute on function public.web_owner_beneficiaries(text, text) to anon, authenticated, service_role;
