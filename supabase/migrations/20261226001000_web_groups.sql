-- Grupy kapitałowe liczone w bazie. Dotąd strona pobierała wszystkie powiązania spółka–spółka (~2 MB przy 70 tys.
-- podmiotów) i liczyła grupy sama; przy pełnym KRS przekroczyłoby to pamięć i czas Workera.
-- Grupa = spójna składowa powiązań właścicielskich. Szczyt: spółka, której nikt w grupie nie posiada, z największą
-- liczbą posiadanych spółek, potem największym kapitałem (jak dotąd na stronie).
-- Wiersze nieaktualne są oznaczane (head = null, live = false), nic nie jest usuwane.
-- Wycofanie: refresh_web_meta z 20261226000800 bez wywołania refresh_web_groups.

create table if not exists etl.web_group_link (
  holder character(10) not null, target character(10) not null, pct numeric, role text not null, live boolean not null default true,
  primary key (holder, target));
create index if not exists web_group_link_target on etl.web_group_link (target);
create table if not exists etl.web_group_member (krs character(10) primary key, head character(10));
create index if not exists web_group_member_head on etl.web_group_member (head);
create table if not exists etl.web_group (head character(10) primary key, size int not null, capital numeric not null, woj text);
create index if not exists web_group_size on etl.web_group (size desc, capital desc);

create or replace function public.refresh_web_groups()
returns integer
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  changed bigint;
  n integer;
begin
  create temp table _gl (holder character(10), target character(10), pct numeric, role text) on commit drop;
  create temp table _gn (krs character(10) primary key, label character(10) not null) on commit drop;

  insert into _gl
  select distinct on (h.krs, t.krs) h.krs, t.krs, r.ownership_pct, r.role::text
  from relationship r join entity t on t.id = r.target_entity_id join entity h on h.id = r.holder_entity_id
  where r.valid_to is null and h.krs is not null and t.krs is not null and h.id <> t.id
    and r.role in ('shareholder', 'general_partner', 'limited_partner', 'founder', 'beneficial_owner')
  order by h.krs, t.krs, (r.ownership_pct is null), r.role;

  -- spójne składowe: etykieta = najmniejszy KRS wśród sąsiadów, ze skracaniem łańcuchów etykiet
  insert into _gn select k, k from (select holder as k from _gl union select target from _gl) x;
  analyze _gl; analyze _gn;
  loop
    update _gn g set label = m.label
    from (select k, min(label) as label from (
            select l.holder as k, b.label from _gl l join _gn b on b.krs = l.target
            union all select l.target, a.label from _gl l join _gn a on a.krs = l.holder) e group by k) m
    where m.k = g.krs and m.label < g.label;
    get diagnostics changed = row_count;
    exit when changed = 0;
    update _gn g set label = p.label from _gn p where p.krs = g.label and p.label < g.label;
  end loop;

  insert into etl.web_group_link as t (holder, target, pct, role) select holder, target, pct, role from _gl
  on conflict (holder, target) do update set pct = excluded.pct, role = excluded.role, live = true
  where (t.pct, t.role, t.live) is distinct from (excluded.pct, excluded.role, true);
  update etl.web_group_link t set live = false where t.live and not exists (select 1 from _gl g where g.holder = t.holder and g.target = t.target);

  create temp table _gh (label character(10) primary key, head character(10), size int, capital numeric) on commit drop;
  insert into _gh
  select g.label, (array_agg(g.krs order by (h.target is not null), coalesce(o.n, 0) desc, coalesce(e.share_capital, 0) desc, g.krs))[1],
         count(*), coalesce(sum(e.share_capital), 0)
  from _gn g join entity e on e.krs = g.krs
  left join (select distinct target from _gl) h on h.target = g.krs
  left join (select holder, count(*) as n from _gl group by holder) o on o.holder = g.krs
  group by g.label;

  insert into etl.web_group_member as t (krs, head) select g.krs, h.head from _gn g join _gh h on h.label = g.label
  on conflict (krs) do update set head = excluded.head where t.head is distinct from excluded.head;
  update etl.web_group_member t set head = null where t.head is not null and not exists (select 1 from _gn g where g.krs = t.krs);

  insert into etl.web_group as t (head, size, capital, woj)
  select h.head, h.size, h.capital, lower(e.voivodeship) from _gh h join entity e on e.krs = h.head
  on conflict (head) do update set size = excluded.size, capital = excluded.capital, woj = excluded.woj
  where (t.size, t.capital, t.woj) is distinct from (excluded.size, excluded.capital, excluded.woj);
  update etl.web_group t set size = 0, capital = 0 where t.size > 0 and not exists (select 1 from _gh h where h.head = t.head);

  analyze etl.web_group_link, etl.web_group_member, etl.web_group;
  select count(*) into n from _gh;
  return n;
end;
$function$;

-- Lista grup: {rows: [[krs, slug, nazwa, miasto, województwo, liczba spółek, kapitał]], total, linked}
create or replace function public.web_groups(sort text default 'size', woj text default null, lim integer default 200)
returns json
language plpgsql stable security definer
set search_path to 'public'
as $function$
declare
  cond text := 'g.size > 1';
  res json;
begin
  if nullif(woj, '') is not null then cond := cond || format(' and g.woj = %L', lower(woj)); end if;
  execute format($q$
    select json_build_object(
      'total', (select count(*) from etl.web_group g where %1$s),
      'linked', (select coalesce(sum(size), 0) from etl.web_group),
      'rows', (select coalesce(json_agg(json_build_array(e.krs, e.slug, e.name, e.city, g.woj, g.size, g.capital) order by %2$s), '[]'::json)
               from (select * from etl.web_group g where %1$s order by %2$s limit %3$s) g join entity e on e.krs = g.head))$q$,
    cond, case when sort = 'capital' then 'g.capital desc, g.size desc' else 'g.size desc, g.capital desc' end,
    least(greatest(coalesce(lim, 200), 1), 500)) into res;
  return res;
end;
$function$;

-- [krs szczytu, slug, nazwa, liczba spółek] albo null
create or replace function public.web_group_brief(krs text)
returns json
language sql stable security definer
set search_path to 'public'
as $function$
  select json_build_array(e.krs, e.slug, e.name, g.size)
  from etl.web_group_member m join etl.web_group g on g.head = m.head join entity e on e.krs = m.head
  where m.krs = lpad(web_group_brief.krs, 10, '0')::bpchar;
$function$;

-- Otoczenie spółki w jej grupie: najbliższe spółki (najwyżej lim) i powiązania między nimi.
-- Z drugim numerem: tylko spółki na najkrótszej drodze między nimi (puste, gdy drogi nie ma).
-- {head, size, links: [[posiadacz, spółka, udział, rola]], linked: [[krs, nazwa, slug, miasto, województwo, kapitał, status, rejestracja, pkd]]}
create or replace function public.web_group(krs text, target text default null, lim integer default 500)
returns json
language plpgsql stable security definer
set search_path to 'public'
as $function$
declare
  a character(10) := lpad(krs, 10, '0');
  b character(10) := lpad(target, 10, '0');
  max_nodes int := case when target is null then least(greatest(coalesce(lim, 500), 1), 1000) else 20000 end;
  hd character(10);
  nodes character(10)[] := array[a];
  prevs character(10)[] := array[null::character(10)];
  frontier character(10)[] := array[a];
  nx character(10)[];
  pv character(10)[];
  chain character(10)[];
  cur character(10);
begin
  select m.head into hd from etl.web_group_member m where m.krs = a;
  if hd is null then return null; end if;
  if target is not null and not exists (select 1 from etl.web_group_member m where m.krs = b and m.head = hd) then
    return json_build_object('head', hd, 'size', 0, 'links', '[]'::json, 'linked', '[]'::json);
  end if;
  while cardinality(frontier) > 0 and cardinality(nodes) < max_nodes and (target is null or not b = any(nodes)) loop
    select array_agg(x.n), array_agg(x.p) into nx, pv from (
      select distinct on (y.n) y.n, y.p from (
        select l.target as n, l.holder as p from etl.web_group_link l where l.live and l.holder = any(frontier)
        union all select l.holder, l.target from etl.web_group_link l where l.live and l.target = any(frontier)) y
      where not exists (select 1 from unnest(nodes) u where u = y.n)
      order by y.n, y.p limit max_nodes - cardinality(nodes)) x;
    frontier := coalesce(nx, '{}');
    nodes := nodes || frontier;
    prevs := prevs || coalesce(pv, '{}');
  end loop;
  if target is not null then
    if not b = any(nodes) then return json_build_object('head', hd, 'size', 0, 'links', '[]'::json, 'linked', '[]'::json); end if;
    cur := b;
    while cur is not null loop
      chain := chain || cur;
      cur := prevs[array_position(nodes, cur)];
    end loop;
    nodes := chain;
  elsif not hd = any(nodes) then
    nodes := nodes || hd;
  end if;
  return json_build_object('head', hd, 'size', (select g.size from etl.web_group g where g.head = hd),
    'links', (select coalesce(json_agg(json_build_array(l.holder, l.target, l.pct, l.role)), '[]'::json)
              from etl.web_group_link l where l.live and l.holder = any(nodes) and l.target = any(nodes)),
    'linked', (select coalesce(json_agg(json_build_array(e.krs, e.name, e.slug, e.city, e.voivodeship, e.share_capital, e.status, e.registered_at, w.primary_code)), '[]'::json)
               from entity e left join etl.web_entity w on w.id = e.id where e.krs = any(nodes)));
end;
$function$;

revoke all on function public.refresh_web_groups(), public.web_groups(text, text, integer), public.web_group_brief(text), public.web_group(text, text, integer) from public, anon, authenticated;
grant execute on function public.web_groups(text, text, integer), public.web_group_brief(text), public.web_group(text, text, integer) to anon, service_role;

create or replace function public.refresh_web_meta()
returns timestamp with time zone
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  t timestamptz;
  segs jsonb;
begin
  perform public.refresh_web_entity();
  perform public.refresh_web_facets();
  perform public.refresh_web_dist();
  perform public.refresh_web_groups();
  select jsonb_object_agg(k.woj, public.web_segments(jsonb_build_array(
           case when k.woj = '' then '{}'::jsonb else jsonb_build_object('woj', k.woj) end))::jsonb -> 0)
    into segs
    from (select '' as woj union select distinct w.woj from etl.web_entity w where w.woj <> '') k;
  insert into etl.web_meta_cache (id, built_at, data)
  values (1, now(), (public.web_meta_build()::jsonb || jsonb_build_object('segments', segs))::json)
  on conflict (id) do update set built_at = excluded.built_at, data = excluded.data
  returning built_at into t;
  return t;
end;
$function$;

select public.refresh_web_groups();
