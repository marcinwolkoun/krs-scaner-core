-- 1. Poziomy wyżej (klasa, grupa, dział, sekcja) są urzędowe, gdy mają urzędową podklasę.
with recursive up as (
  select parent_id as id from public.pkd_code where official and level = 'subclass'
  union
  select p.parent_id from public.pkd_code p join up on up.id = p.id
)
update public.pkd_code p set official = true from up where p.id = up.id and not p.official;

-- 2. Główna branża tylko z urzędowego kodu: stary główny kod (PKD 2004) nie może dać dzisiejszej branży.
do $do$
declare d text := pg_get_functiondef('public.web_primary_pkd()'::regprocedure);
begin
  if position('official' in d) = 0 then
    d := replace(d, 'p7.version = ''2007'' and p7.code', 'p.official and p7.official and p7.version = ''2007'' and p7.code');
    d := replace(d, 'where p.version = ''2007'' or p7.id', 'where (p.version = ''2007'' and p.official) or p7.id');
    if (length(d) - length(replace(d, 'official', ''))) / 8 <> 3 then raise exception 'web_primary_pkd: nieoczekiwana treść funkcji'; end if;
    execute d;
  end if;
  -- drzewo branż bez kodów spoza słownika
  d := pg_get_functiondef('public.web_meta_build()'::regprocedure);
  if position('p.official' in d) = 0 then
    d := replace(d, 'par.id = p.parent_id where p.version = ''2007'')', 'par.id = p.parent_id where p.version = ''2007'' and p.official)');
    if position('p.official' in d) = 0 then raise exception 'web_meta_build: nieoczekiwana treść funkcji'; end if;
    execute d;
  end if;
  -- wiersz spółki: stary kod z dopiskiem „~” (strona pokazuje wtedy PKD 2004)
  d := pg_get_functiondef('public.web_company_rows(uuid[])'::regprocedure);
  if position('p.official' in d) = 0 then
    d := replace(d, 'then p.code || case', 'then p.code || case when p.official then '''' else ''~'' end || case');
    if position('p.official' in d) = 0 then raise exception 'web_company_rows: nieoczekiwana treść funkcji'; end if;
    execute d;
  end if;
end;
$do$;

-- 3. Wszystkie kody spółki (id podklas PKD 2007; kody 2025 przez odpowiednik) do filtra „także pozostała działalność”.
-- Lista ze starymi kodami i bez głównego to cała PKD 2004, także te kody, które przypadkiem istnieją do dziś: pomijamy ją.
alter table etl.web_entity add column if not exists pkd_all int[];
create index if not exists web_entity_pkd_all on etl.web_entity using gin (pkd_all);

create or replace function etl.entity_pkd_all(ids uuid[] default null) returns table (entity_id uuid, codes int[])
language sql stable set search_path to 'public' as $$
  with c as (
    select p.id, p.official, case when p.version = '2007' and p.official then p.id else p7.id end as id07
    from pkd_code p
    left join etl.pkd_2025_map m on p.version = '2025' and m.code25 = p.code
    left join pkd_code p7 on p.version = '2025' and p.official and p7.version = '2007' and p7.official and p7.code = coalesce(m.code07, p.code)
    where p.level = 'subclass'
  ),
  ep as (
    -- osobne gałęzie, bo „= any(ids)” z parametrem przechodzi całą listę przy każdym wierszu
    select x.entity_id, x.pkd_id, x.is_primary from entity_pkd x where ids is null and x.valid_to is null
    union all
    select x.entity_id, x.pkd_id, x.is_primary from unnest(ids) i join entity_pkd x on x.entity_id = i where x.valid_to is null
  )
  select ep.entity_id,
         case when bool_or(not c.official) and not bool_or(ep.is_primary) then null
              else array_agg(distinct c.id07) filter (where c.id07 is not null) end
  from ep join c on c.id = ep.pkd_id
  group by ep.entity_id
$$;

do $do$
declare d text := pg_get_functiondef('public.refresh_web_entity()'::regprocedure);
begin
  if position('pkd_all' in d) = 0 then
    d := replace(d, 'gmina, status_since)' || E'\n  with', 'gmina, status_since, pkd_all)' || E'\n  with');
    d := replace(d, 'etl.gmina_name(e.municipality), e.status_since', 'etl.gmina_name(e.municipality), e.status_since, pa.codes');
    d := replace(d, 'left join pk on pk.id = e.id', 'left join pk on pk.id = e.id' || E'\n  left join etl.entity_pkd_all() pa on pa.entity_id = e.id');
    d := replace(d, 'status_since = excluded.status_since', 'status_since = excluded.status_since, pkd_all = excluded.pkd_all');
    d := replace(d, 't.gmina, t.status_since)', 't.gmina, t.status_since, t.pkd_all)');
    d := replace(d, 'excluded.gmina, excluded.status_since)', 'excluded.gmina, excluded.status_since, excluded.pkd_all)');
    if (length(d) - length(replace(d, 'pkd_all', ''))) / 7 <> 6 then raise exception 'refresh_web_entity: nieoczekiwana treść funkcji'; end if;
    execute d;
  end if;

  d := pg_get_functiondef('public.web_filter_sql(jsonb)'::regprocedure);
  if position('pkd_all' in d) = 0 then
    d := replace(d, $x$  if v ~ '^[A-Z]$' then c := c || format('w.section = %L', v);$x$,
$x$  if v is not null and coalesce((p->>'pkd_any')::boolean, false) then
    c := c || format('w.pkd_all && %L::int[]', array(select k.id from public.pkd_code k where k.version = '2007' and k.level = 'subclass' and k.official
      and case when v ~ '^[A-Z]$' then k.section::text = v else starts_with(k.code, v) end order by k.id));
  elsif v ~ '^[A-Z]$' then c := c || format('w.section = %L', v);$x$);
    if position('pkd_all' in d) = 0 then raise exception 'web_filter_sql: nieoczekiwana treść funkcji'; end if;
    execute d;
  end if;
end;
$do$;
