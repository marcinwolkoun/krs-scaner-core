-- Co zmienił wpis: porównanie poprzedniego i nowego odczytu odpisu, zapisywane przy wpisie KRS.
-- Tylko gdy numer wpisu wzrósł, więc ponowne odczyty tym samym lub nowszym kodem niczego nie dopisują.
-- Osób nie wymieniamy: przy organach i wspólnikach są liczby [doszło, ubyło], przy reprezentacji sam znacznik.
alter table public.krs_entry add column if not exists changes jsonb;
comment on column public.krs_entry.changes is
  'Zmiany od poprzedniego odczytu: name/address/legal_form/status/pkd/capital = [było, jest]; board/supervisory/proxy/owners = [doszło, ubyło]; representation = true';
create index if not exists krs_entry_changes_idx on public.krs_entry (entry_date desc, id desc) where changes is not null;

create or replace function etl.address_line(e public.entity) returns text language sql immutable as $$
  select concat_ws(', ', nullif(concat_ws(' ', e.street, concat_ws('/', e.building_no, e.unit_no)), ''), nullif(concat_ws(' ', e.postal_code, e.city), ''))
$$;

-- old: wiersz sprzed zapisu; existed i seen: powiązania sprzed zapisu i obecne.
create or replace function etl.entry_changes(old public.entity, eid uuid, old_rule text, existed uuid[], seen uuid[], owners_known boolean)
returns jsonb language sql stable set search_path to 'public' as $$
  with n as (select * from entity where id = eid),
  rel as (
    select case when r.role in ('board_president', 'board_member', 'liquidator') then 'board'
                when r.role in ('supervisory_board', 'audit_committee') then 'supervisory'
                when r.role = 'proxy' then 'proxy'
                when r.role in ('shareholder', 'general_partner', 'limited_partner') and owners_known then 'owners' end as k,
           count(*) filter (where not r.id = any(existed)) as plus, count(*) filter (where not r.id = any(seen)) as minus
    from relationship r where r.id = any(existed || seen) group by 1
  )
  select nullif(jsonb_strip_nulls(jsonb_build_object(
      'name', case when n.name is distinct from old.name then jsonb_build_array(old.name, n.name) end,
      'address', case when etl.address_line(n::entity) is distinct from etl.address_line(old) then jsonb_build_array(etl.address_line(old), etl.address_line(n::entity)) end,
      'legal_form', case when n.legal_form is distinct from old.legal_form then jsonb_build_array(old.legal_form, n.legal_form) end,
      'status', case when n.status is distinct from old.status then jsonb_build_array(old.status, n.status) end,
      'capital', case when n.share_capital is distinct from old.share_capital then jsonb_build_array(old.share_capital, n.share_capital) end,
      'pkd', case when n.primary_pkd_id is distinct from old.primary_pkd_id then jsonb_build_array(
        (select code from pkd_code where id = old.primary_pkd_id), (select code from pkd_code where id = n.primary_pkd_id)) end,
      'representation', case when old_rule is distinct from (select representation_rule from entity_representation where entity_id = eid) then true end
    )) || coalesce((select jsonb_object_agg(k, jsonb_build_array(plus, minus)) from rel where k is not null and plus + minus > 0), '{}'), '{}')
  from n
$$;
revoke all on function etl.entry_changes(public.entity, uuid, text, uuid[], uuid[], boolean) from public;

do $$
declare
  d text := pg_get_functiondef('etl.load_krs_extract(jsonb)'::regprocedure);
  pair text[];
  pairs text[][] := array[
    ['  closed int;' || E'\n' || 'begin' || E'\n',
     '  closed int;' || E'\n' || '  old entity;' || E'\n' || '  old_no int;' || E'\n' || '  old_rule text;' || E'\n' || 'begin' || E'\n'
     || '  select * into old from entity where krs = e->>''krs'';' || E'\n'
     || '  if old.id is not null then' || E'\n'
     || '    select max(entry_no) into old_no from krs_entry where entity_id = old.id;' || E'\n'
     || '    select representation_rule into old_rule from entity_representation where entity_id = old.id;' || E'\n'
     || '  end if;' || E'\n'],
    ['insert into krs_entry (entity_id, entry_no, entry_date, court, case_signature)', 'insert into krs_entry (entity_id, entry_no, entry_date, court, case_signature, changes)'],
    ['x->''entry''->>''court'', x->''entry''->>''signature'')',
     'x->''entry''->>''court'', x->''entry''->>''signature'',' || E'\n'
     || '      case when old_no < (x->''entry''->>''no'')::int then etl.entry_changes(old, eid, old_rule, existed, seen, owners_known) end)']
  ];
begin
  if position('entry_changes' in d) > 0 then return; end if;
  foreach pair slice 1 in array pairs loop
    if position(pair[1] in d) = 0 then raise exception 'load_krs_extract: brak fragmentu %', pair[1]; end if;
    d := replace(d, pair[1], pair[2]);
  end loop;
  execute d;
end $$;

-- /zmiany: filtr p.co (zarząd, adres, kapitał…) i zapisane zmiany przy wpisie.
create or replace function public.web_recent_changes(p jsonb) returns json
language plpgsql stable security definer set search_path to 'public' as $$
declare
  woj text := lower(nullif(p->>'woj', ''));
  pkd text := nullif(p->>'pkd', '');
  kind text := coalesce(nullif(p->>'kind', ''), 'all');
  co text := nullif(p->>'co', '');
  lim int := least(greatest(coalesce((p->>'lim')::int, 50), 1), 100);
  off int := least(greatest(coalesce((p->>'off')::int, 0), 0), 5000);
  cond text := 'k.entry_date <= current_date';
  res json;
begin
  if woj is not null then cond := cond || format(' and w.woj = %L', woj); end if;
  if pkd is not null then cond := cond || case when pkd ~ '^[A-Z]$' then format(' and w.section = %L', pkd) else format(' and w.primary_code like %L', pkd || '%') end; end if;
  if co is not null then cond := cond || format(' and k.changes is not null and k.changes ? %L', co);
  elsif kind = 'new' then cond := cond || ' and k.entry_no = 1';
  elsif kind = 'rdf' then cond := cond || ' and k.entry_no > 1 and k.case_signature like ''RDF/%''';
  elsif kind = 'court' then cond := cond || ' and k.entry_no > 1 and coalesce(k.case_signature, '''') not like ''RDF/%''';
  end if;
  execute format($q$
    with hits as (
      select w.krs, k.entry_no, k.entry_date, k.case_signature, k.changes, k.id
      from public.krs_entry k join etl.web_entity w on w.id = k.entity_id
      where %s order by k.entry_date desc, k.id desc limit %s offset %s)
    select json_build_object('more', (select count(*) from hits) > %s,
      'rows', coalesce((select json_agg(json_build_array(krs, entry_no, entry_date, case_signature, changes) order by entry_date desc, id desc)
                        from (select * from hits order by entry_date desc, id desc limit %s) r), '[]'::json))$q$, cond, lim + 1, off, lim, lim) into res;
  return res;
end;
$$;

create or replace function public.web_watch_changes(krs text[]) returns json
language sql stable security definer set search_path to 'public' as $$
  with e as (
    select e.id, e.krs from entity e
    where e.krs = any(array(select lpad(regexp_replace(x, '[^0-9]', '', 'g'), 10, '0')::bpchar from unnest(web_watch_changes.krs[1:30]) x))
  ),
  hits as (
    select e.krs, k.entry_no, k.entry_date, k.case_signature, k.changes
    from e join krs_entry k on k.entity_id = e.id
    where k.entry_date <= current_date
    order by k.entry_date desc, k.id desc
    limit 100
  )
  select json_build_object('more', false,
    'rows', coalesce((select json_agg(json_build_array(krs, entry_no, entry_date, case_signature, changes) order by entry_date desc) from hits), '[]'::json));
$$;
