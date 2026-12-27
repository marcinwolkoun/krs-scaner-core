-- Upadłości, likwidacje i restrukturyzacje: data otwarcia przy spółce i zestawienie dla strony /upadlosci.
alter table public.entity add column if not exists status_since date;
comment on column public.entity.status_since is 'Data otwarcia trwającej upadłości, likwidacji albo restrukturyzacji (dział 6 odpisu KRS); null, gdy odpis jej nie podaje.';
create index if not exists entity_distress_idx on public.entity (status, status_since desc)
  where status in ('in_bankruptcy', 'in_liquidation', 'in_restructuring');

do $do$
declare
  def text := pg_get_functiondef('etl.load_krs_extract(jsonb)'::regprocedure);
  old_sql text := E'  returning id, (xmax = 0) into eid, is_new;\n';
begin
  if position('status_since' in def) = 0 then
    if position(old_sql in def) = 0 then raise exception 'load_krs_extract: nie znaleziono fragmentu do zmiany'; end if;
    execute replace(def, old_sql, old_sql
      || E'  update entity set status_since = (e->>''status_since'')::date\n'
      || E'  where id = eid and e ? ''status_since'' and status_since is distinct from (e->>''status_since'')::date;\n');
  end if;

  def := pg_get_functiondef('etl.save_krs_history(jsonb)'::regprocedure);
  if position('status_since' in def) = 0 then
    old_sql := E'    update entity set status = (x->>''status'')::entity_status, updated_at = now()\n'
      || E'    where id = eid and x ? ''status'' and status <> ''deregistered'' and status::text <> x->>''status''\n';
    if position(old_sql in def) = 0 then raise exception 'save_krs_history: nie znaleziono fragmentu do zmiany'; end if;
    execute replace(def, old_sql,
      E'    update entity set status = (x->>''status'')::entity_status, status_since = (x->>''status_since'')::date, updated_at = now()\n'
      || E'    where id = eid and x ? ''status'' and status <> ''deregistered''\n'
      || E'      and (status::text, status_since) is distinct from (x->>''status'', (x->>''status_since'')::date)\n');
  end if;
end $do$;

-- Liczby w branżach i województwach oraz najnowsze otwarcia. Filtry: kind (stan), woj, pkd (dział).
create or replace function public.web_distress(kind text default null, woj text default null, pkd text default null, lim int default 100)
returns json
language plpgsql stable security definer
set search_path to 'public'
as $function$
declare
  k text := nullif(kind, '');
  v text := lower(nullif(woj, ''));
  d text := nullif(pkd, '');
  r json;
begin
  if k is not null and k not in ('in_bankruptcy', 'in_liquidation', 'in_restructuring') then k := null; end if;
  with g as materialized (
    select w.woj, left(w.primary_code, 2) as div, count(*) as n,
           count(*) filter (where w.status = 'in_bankruptcy') as b,
           count(*) filter (where w.status = 'in_liquidation') as l,
           count(*) filter (where w.status = 'in_restructuring') as s
    from etl.web_entity w group by 1, 2
  ), rows as (
    select e.krs, e.slug, e.name, e.city, w.woj, w.primary_code, e.status::text as status, e.status_since
    from entity e join etl.web_entity w on w.id = e.id
    where e.status in ('in_bankruptcy', 'in_liquidation', 'in_restructuring')
      and (k is null or e.status::text = k) and (v is null or w.woj = v) and (d is null or left(w.primary_code, 2) = d)
      and e.status_since is not null
    order by e.status_since desc, e.krs limit least(greatest(coalesce(lim, 100), 1), 200)
  )
  select json_build_object(
    'total', (select json_build_array(coalesce(sum(n), 0), coalesce(sum(b), 0), coalesce(sum(l), 0), coalesce(sum(s), 0)) from g where (v is null or g.woj = v) and (d is null or g.div = d)),
    'woj', (select coalesce(json_agg(json_build_array(x.woj, x.n, x.b, x.l, x.s) order by x.woj), '[]') from (select g.woj, sum(n) n, sum(b) b, sum(l) l, sum(s) s from g where g.woj <> '' and (d is null or g.div = d) group by 1 having sum(n) >= 50) x),
    'div', (select coalesce(json_agg(json_build_array(x.div, x.n, x.b, x.l, x.s) order by x.div), '[]') from (select g.div, sum(n) n, sum(b) b, sum(l) l, sum(s) s from g where g.div is not null and (v is null or g.woj = v) group by 1 having sum(n) >= 50) x),
    'rows', (select coalesce(json_agg(json_build_array(krs, slug, name, city, rows.woj, left(primary_code, 2), status, status_since)), '[]') from rows)
  ) into r;
  return r;
end;
$function$;
revoke all on function public.web_distress(text, text, text, int) from public;
grant execute on function public.web_distress(text, text, text, int) to anon, authenticated, service_role;
