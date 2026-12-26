-- Szybkość wyszukiwarki przy pełnym KRS (ok. 700 tys. podmiotów), limit anon 3 s.
-- 1) Warunki filtrów jako tekst SQL tylko z podanych filtrów (web_filter_sql): zwykłe plany z indeksami, bez planu ogólnego.
-- 2) Szukanie tekstowe tylko w wąskiej etl.web_entity: nazwa po oczyszczeniu (name_n) i jej rdzeń bez formy prawnej (name_core)
--    są policzone przy odświeżaniu, więc ocena trafień nie woła wyrażeń regularnych i nie czyta szerokiej tabeli entity.
-- 3) Liczniki przy jednym prostym filtrze (nic, województwo, sekcja, dział PKD) i rozkłady do pozycji spółki
--    są policzone z góry przy odświeżaniu (etl.web_facets, etl.web_dist).
-- Wyniki funkcji mają ten sam kształt co wcześniej. Wycofanie: definicje z 20261226000600 i 20261226000700
-- oraz 20261224000100 (web_company_position), 20261226000400 (web_list).

alter table etl.web_entity add column if not exists name_n text, add column if not exists name_core text;

create table if not exists etl.web_facets (key text primary key, total bigint not null, facets json not null);
create table if not exists etl.web_dist (
  scope text not null, key text not null, metric text not null,
  n bigint not null, median double precision,
  vals double precision[] not null,  -- różne wartości rosnąco
  below bigint[] not null,           -- ile podmiotów ma wartość mniejszą
  same bigint[] not null,            -- ile ma dokładnie tę wartość
  primary key (scope, key, metric));

create or replace function public.web_name_core(n text)
returns text language sql immutable parallel safe
as $$ select regexp_replace(n, '( (sp|spolka|spolki|z|o|oo|zoo|s|a|sa|k|sk|spk|ska|j|sj|spj|sc|p|pa|ograniczona|odpowiedzialnoscia|akcyjna|komandytowa|komandytowo|jawna|cywilna|partnerska|w|likwidacji|upadlosci|organizacji))+$', '') $$;

CREATE OR REPLACE FUNCTION public.refresh_web_entity()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n integer;
begin
  insert into etl.web_entity as t (id, krs, name_norm, primary_code, section, woj, city, city_norm, status, has_fin, revenue, capital, registered_at, legal_form, nip, regon, board, shareholders, corp_holders, subsidiaries, pkd_count, has_proxy, name_n, name_core)
  with
  rel as (
    select r.target_entity_id as id,
           count(*) filter (where r.role in ('board_president', 'board_member')) as board,
           count(*) filter (where r.role in ('shareholder', 'general_partner', 'limited_partner', 'founder')) as shareholders,
           count(distinct r.holder_entity_id) filter (where r.role in ('shareholder', 'general_partner', 'limited_partner', 'founder')
                                                       and r.holder_entity_id is not null) as corp_holders,
           bool_or(r.role = 'proxy') as has_proxy
    from relationship r
    where r.valid_to is null
    group by r.target_entity_id
  ),
  subs as (
    select r.holder_entity_id as id, count(distinct r.target_entity_id) as n
    from relationship r
    where r.valid_to is null and r.holder_entity_id is not null and r.holder_entity_id <> r.target_entity_id
      and r.role in ('shareholder', 'general_partner', 'limited_partner', 'founder')
    group by r.holder_entity_id
  ),
  pk as (
    select ep.entity_id as id, count(*) as n
    from entity_pkd ep join pkd_code p on p.id = ep.pkd_id and p.version = '2007'
    where ep.valid_to is null
    group by ep.entity_id
  )
  select e.id, e.krs, e.name_norm, pr.code, pr.section, lower(e.voivodeship), upper(e.city),
         public.normalize_text(e.city), e.status::text,
         exists (select 1 from financial_statement fs where fs.entity_id = e.id and fs.is_effective and not fs.is_consolidated),
         e.latest_revenue, e.share_capital, e.registered_at, e.legal_form::text, e.nip, e.regon,
         least(coalesce(rel.board, 0), 32767), least(coalesce(rel.shareholders, 0), 32767),
         least(coalesce(rel.corp_holders, 0), 32767), least(coalesce(subs.n, 0), 32767),
         least(coalesce(pk.n, 0), 32767), coalesce(rel.has_proxy, false),
         nn.n, public.web_name_core(nn.n)
  from entity e
  cross join lateral (select regexp_replace(btrim(e.name_norm), '\s+', ' ', 'g') as n offset 0) nn
  left join public.web_primary_pkd() pr on pr.entity_id = e.id
  left join rel on rel.id = e.id
  left join subs on subs.id = e.id
  left join pk on pk.id = e.id
  where e.krs is not null
  on conflict (id) do update set
    krs = excluded.krs, name_norm = excluded.name_norm, primary_code = excluded.primary_code, section = excluded.section, woj = excluded.woj, city = excluded.city, city_norm = excluded.city_norm, status = excluded.status, has_fin = excluded.has_fin, revenue = excluded.revenue, capital = excluded.capital, registered_at = excluded.registered_at, legal_form = excluded.legal_form, nip = excluded.nip, regon = excluded.regon, board = excluded.board, shareholders = excluded.shareholders, corp_holders = excluded.corp_holders, subsidiaries = excluded.subsidiaries, pkd_count = excluded.pkd_count, has_proxy = excluded.has_proxy, name_n = excluded.name_n, name_core = excluded.name_core
  where (t.krs, t.name_norm, t.primary_code, t.section, t.woj, t.city, t.city_norm, t.status, t.has_fin, t.revenue, t.capital, t.registered_at, t.legal_form, t.nip, t.regon, t.board, t.shareholders, t.corp_holders, t.subsidiaries, t.pkd_count, t.has_proxy, t.name_n, t.name_core)
     is distinct from
        (excluded.krs, excluded.name_norm, excluded.primary_code, excluded.section, excluded.woj, excluded.city, excluded.city_norm, excluded.status, excluded.has_fin, excluded.revenue, excluded.capital, excluded.registered_at, excluded.legal_form, excluded.nip, excluded.regon, excluded.board, excluded.shareholders, excluded.corp_holders, excluded.subsidiaries, excluded.pkd_count, excluded.has_proxy, excluded.name_n, excluded.name_core);

  -- podmioty, które zniknęły z bazy albo straciły numer KRS
  delete from etl.web_entity w
  where not exists (select 1 from entity e where e.id = w.id and e.krs is not null);

  select count(*) into n from etl.web_entity;
  return n;
end;
$function$;

-- Warunki z filtrów strony jako tekst (alias tabeli: w). Każda wartość przechodzi przez %L albo rzutowanie na liczbę.
create or replace function public.web_filter_sql(p jsonb)
returns text
language plpgsql stable
set search_path to 'public'
as $function$
declare
  c text[] := array['true'];
  arr text[];
  v text;
begin
  v := nullif(p->>'pkd', '');
  if v ~ '^[A-Z]$' then c := c || format('w.section = %L', v);
  elsif v is not null then c := c || format('w.primary_code like %L', v || '%'); end if;
  if nullif(p->>'woj', '') is not null then c := c || format('w.woj = %L', lower(p->>'woj')); end if;
  if nullif(p->>'city', '') is not null then c := c || format('w.city = %L', upper(p->>'city')); end if;
  if jsonb_typeof(p->'cities') = 'array' then
    arr := array(select upper(jsonb_array_elements_text(p->'cities')));
    c := c || format('w.city = any(%L::text[])', arr);
  end if;
  if nullif(btrim(p->>'addr'), '') is not null then
    c := c || format('w.id in (select a.id from public.web_address_hits(%L) a)', p->>'addr');
  end if;
  if jsonb_typeof(p->'status') = 'array' and p->'status' <> '[]' then
    arr := array(select jsonb_array_elements_text(p->'status'));
    c := c || format('w.status = any(%L::text[])', arr);
  end if;
  if jsonb_typeof(p->'form') = 'array' and p->'form' <> '[]' then
    arr := array(select jsonb_array_elements_text(p->'form'));
    c := c || format('w.legal_form = any(%L::text[])', arr);
  end if;
  if p->>'cap_min' is not null then c := c || format('w.capital >= %L::numeric', (p->>'cap_min')::numeric); end if;
  if p->>'cap_max' is not null then c := c || format('w.capital <= %L::numeric', (p->>'cap_max')::numeric); end if;
  if p->>'reg_from' is not null then c := c || format('w.registered_at >= %L::date', make_date((p->>'reg_from')::int, 1, 1)); end if;
  if p->>'reg_to' is not null then c := c || format('w.registered_at < %L::date', make_date((p->>'reg_to')::int + 1, 1, 1)); end if;
  if p->>'board_min' is not null then c := c || format('w.board >= %s', (p->>'board_min')::int); end if;
  if p->>'board_max' is not null then c := c || format('w.board <= %s', (p->>'board_max')::int); end if;
  c := c || case p->>'grp'
    when 'any' then array['(w.corp_holders > 0 or w.subsidiaries > 0)']
    when 'parent' then array['w.subsidiaries > 0']
    when 'sub' then array['w.corp_holders > 0']
    when 'none' then array['w.corp_holders = 0 and w.subsidiaries = 0']
    else array[]::text[] end;
  if coalesce((p->>'proxy')::boolean, false) then c := c || 'w.has_proxy'::text; end if;
  if p->>'rev_min' is not null then c := c || format('w.revenue >= %L::numeric', (p->>'rev_min')::numeric); end if;
  if p->>'rev_max' is not null then c := c || format('w.revenue <= %L::numeric', (p->>'rev_max')::numeric); end if;
  return array_to_string(c, ' and ');
end;
$function$;

create or replace function public.web_filter(p jsonb, ids uuid[])
returns setof etl.web_entity
language plpgsql
stable security definer
set search_path to 'public'
as $function$
begin
  return query execute 'select w.* from etl.web_entity w where ($1 is null or w.id = any($1)) and ' || public.web_filter_sql(p) using ids;
end;
$function$;

CREATE OR REPLACE FUNCTION public.web_text_hits(q text)
 RETURNS TABLE(id uuid, r real)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  raw text := btrim(coalesce(q, ''));
  numraw text := regexp_replace(raw, '^(krs|nip|regon|pl)[\s:.#-]*', '', 'i');
  digits text := regexp_replace(numraw, '[^0-9]', '', 'g');
  numq boolean := length(digits) >= 3 and numraw ~ '^(pl)?[0-9\s./-]+$';
  nq text := btrim(regexp_replace(coalesce(public.normalize_text(raw), ''), '\s+', ' ', 'g'));
  stop text[] := array['sp','spolka','spolki','z','o','oo','zoo','s','a','sa','k','sk','spk','ska','j','sj','spj','sc','p','pa',
                       'ograniczona','odpowiedzialnoscia','akcyjna','komandytowa','komandytowo','jawna','cywilna','partnerska'];
  core text[];
  coreq text;
  name_all text;
  name_any text;
  mixed text;
  words text;
  fuzzy text;
  bonus text;
  sql text;
  n bigint;
begin
  if numq then
    -- Pełny numer (NIP/KRS 10 cyfr, REGON 9 lub 14): dokładne trafienie z indeksów unikalnych.
    -- Bez tego LIKE '%…%' czyta całą tabelę i na zimno przekracza limit 3 s roli anon.
    if length(digits) in (9, 10, 14) then
      return query
        select e.id, 3::real from entity e
        where (length(digits) <= 10 and e.krs = lpad(digits, 10, '0')) or e.nip = digits or e.regon = digits;
      if found then return; end if;
    end if;
    return query
      select e.id, (case when ltrim(e.krs, '0') = ltrim(digits, '0') or e.nip = digits or e.regon = digits then 3
                         when ltrim(e.krs, '0') like ltrim(digits, '0') || '%' or e.nip like digits || '%' or e.regon like digits || '%' then 2
                         else 1 end)::real
      from etl.web_entity e
      where e.krs like '%' || digits || '%' or e.nip like '%' || digits || '%' or e.regon like digits || '%';
    return;
  end if;
  if nq = '' then return; end if;

  core := array(select t from unnest(string_to_array(nq, ' ')) t where t <> '' and not t = any(stop));
  if cardinality(core) = 0 then core := array(select t from unnest(string_to_array(nq, ' ')) t where t <> ''); end if;
  coreq := array_to_string(core, ' ');

  select string_agg(format('w.name_n like %L', '%' || t || '%'), ' and '),
         string_agg(format('w.name_n like %L', '%' || t || '%'), ' or '),
         string_agg(format('(w.name_n like %L or w.city_norm like %L)', '%' || t || '%', '%' || t || '%'), ' and '),
         -- 0,3 za słowo od początku wyrazu, +0,2 gdy to całe słowo
         string_agg(format('case when (%1$L || w.name_n || %1$L) like %2$L then 0.5 when (%1$L || w.name_n) like %3$L then 0.3 else 0 end',
                           ' ', '% ' || t || ' %', '% ' || t || '%'), ' + '),
         string_agg(format('word_similarity(%L, w.name_n)', t), ' + ')
    into name_all, name_any, mixed, words, fuzzy
    from unnest(core) t;

  -- identyczny rdzeń nazwy (bez formy prawnej): +2; nazwa zaczyna się od zapytania: +1
  bonus := format('case when w.name_core = %L then 2 else 0 end + case when w.name_n like %L then 1 else 0 end', coreq, coreq || '%');

  -- samo „spółka”, „sp. z o.o.” itp. pasuje do prawie całej bazy: wtedy tylko nazwy zaczynające się od tych słów
  if core <@ stop then name_all := format('w.name_n like %L', coreq || '%'); end if;

  sql := format($q$
    select w.id, (2 + %4$s + %5$s + similarity(w.name_n, %2$L))::real
    from etl.web_entity w where %3$s
    union all
    select w.id, 0.5::real from public.web_city_prefix(%2$L) c
    join etl.web_entity w on w.woj = c.woj and w.city = c.city$q$,
    coreq || '%', coreq, name_all, bonus, words);
  if cardinality(core) >= 2 then
    sql := sql || format($q$
      union all
      select w.id, (1 + %3$s + similarity(w.name_n, %4$L))::real
      from etl.web_entity w
      where (%1$s) and %2$s$q$, name_any, mixed, words, coreq);
  end if;

  return query execute sql;
  get diagnostics n = row_count;
  if n > 0 or length(coreq) < 4 or core <@ stop then return; end if;

  perform set_config('pg_trgm.word_similarity_threshold', '0.45', true);
  return query execute format($q$
    select w.id, ((%2$s) / %3$s)::real from etl.web_entity w where %1$L <%% w.name_n$q$,
    coreq, fuzzy, cardinality(core));
end;
$function$;

-- Liczniki obok wyników dla wskazanych warunków (jeden odczyt wąskich kolumn).
create or replace function public.web_facets_calc(cond text, ids uuid[], out total bigint, out facets json)
language plpgsql stable security definer
set search_path to 'public'
as $function$
begin
  execute $q$
with g as materialized (
  select grouping(w.legal_form, w.status, w.section, w.woj, w.cb, w.dec) as m,
         w.legal_form, w.status, w.section, w.woj, w.cb, w.dec, count(*) as n
  from (select w.legal_form, w.status, w.section, w.woj, public.web_cap_bucket(w.capital) as cb,
               (extract(year from w.registered_at)::int / 5) * 5 as dec
        from etl.web_entity w where ($1 is null or w.id = any($1)) and $q$ || cond || $q$) w
  group by grouping sets ((), (w.legal_form), (w.status), (w.section), (w.woj), (w.cb), (w.dec))
)
select (select n from g where m = 63), json_build_object(
  'form',    (select coalesce(json_agg(json_build_array(legal_form, n) order by n desc), '[]'::json) from g where m = 31 and legal_form is not null),
  'status',  (select coalesce(json_agg(json_build_array(status, n) order by n desc), '[]'::json) from g where m = 47),
  'section', (select coalesce(json_agg(json_build_array(section, n) order by n desc), '[]'::json) from g where m = 55 and section is not null),
  'woj',     (select coalesce(json_agg(json_build_array(woj, n) order by n desc), '[]'::json) from g where m = 59 and woj <> ''),
  'cap',     (select coalesce(json_agg(json_build_array(cb, n) order by cb), '[]'::json) from g where m = 61),
  'decade',  (select coalesce(json_agg(json_build_array(dec, n) order by dec), '[]'::json) from g where m = 62 and dec is not null))
  $q$ into total, facets using ids;
end;
$function$;

create or replace function public.web_query(p jsonb)
returns json
language plpgsql
stable security definer
set search_path to 'public'
as $function$
declare
  hasq boolean := btrim(coalesce(p->>'q', '')) <> '';
  ord text := coalesce(nullif(p->>'ord', ''), case when coalesce(p->>'q', '') <> '' then 'relevance' else 'capital' end);
  lim int := least(greatest(coalesce((p->>'lim')::int, 50), 1), 500);
  off int := least(greatest(coalesce((p->>'off')::int, 0), 0), 100000);
  cond text := public.web_filter_sql(p);
  ids uuid[];
  rs real[];
  src text;
  ordsql text;
  k text;
  total bigint;
  facets json;
  page uuid[];
  metrics json;
begin
  -- trafienia liczone raz: służą i do filtra, i do kolejności
  if hasq then
    select coalesce(array_agg(x.id), '{}'), coalesce(array_agg(x.r), '{}') into ids, rs
    from (select h.id, max(h.r) as r from public.web_text_hits(p->>'q') h group by h.id) x;
    src := 'unnest($1, $2) as h(id, r) join etl.web_entity w on w.id = h.id';
  else
    src := 'etl.web_entity w';
  end if;

  -- gotowe liczniki, gdy jest najwyżej jeden prosty filtr
  if not hasq then
    k := case cond when 'true' then ''
                   when format('true and w.woj = %L', lower(p->>'woj')) then 'woj:' || lower(p->>'woj')
                   when format('true and w.section = %L', p->>'pkd') then 'pkd:' || (p->>'pkd')
                   when format('true and w.primary_code like %L', (p->>'pkd') || '%') then 'pkd:' || (p->>'pkd') end;
    select c.total, c.facets into total, facets from etl.web_facets c where c.key = k;
  end if;
  if total is null then
    select c.total, c.facets into total, facets from public.web_facets_calc(cond, ids) c;
  end if;

  ordsql := case ord
    when 'relevance' then (case when hasq then 'h.r desc nulls last, ' else '' end)
                          || '(w.status = ''active'')::int desc nulls last, w.revenue desc nulls last, length(w.name_norm), '
    when 'capital' then 'w.capital desc nulls last, '
    when 'capital_asc' then 'w.capital asc nulls last, '
    when 'oldest' then 'w.registered_at asc nulls last, '
    when 'newest' then 'w.registered_at desc nulls last, '
    when 'board' then 'w.board desc, '
    when 'shareholders' then 'w.shareholders desc, '
    when 'subsidiaries' then 'w.subsidiaries desc, '
    else '' end || 'ltrim(w.name_norm), w.krs';

  execute format($q$
    select coalesce(array_agg(id order by rn), '{}'),
           coalesce(json_agg(json_build_array(krs, board, shareholders, corp_holders, subsidiaries, pkd_count, has_proxy) order by rn), '[]'::json)
    from (select w.id, w.krs, w.board, w.shareholders, w.corp_holders, w.subsidiaries, w.pkd_count, w.has_proxy,
                 row_number() over (order by %1$s) as rn
          from %2$s where %3$s
          order by %1$s offset %4$s limit %5$s) x$q$, ordsql, src, cond, off, lim)
    into page, metrics using ids, rs;

  return json_build_object('total', total, 'facets', facets, 'rows', public.web_company_rows(page), 'metrics', metrics);
end;
$function$;

-- Pozycja spółki: z gotowych rozkładów (etl.web_dist), bez czytania całej tabeli.
create or replace function public.web_dist_pct(p_scope text, p_key text, p_metric text, v double precision, higher boolean default false)
returns json
language sql stable security definer
set search_path to 'public'
as $function$
  select json_build_object('pct', case when v is not null then round((100.0 * (
             (case when higher then d.n - coalesce(d.below[i.i] + d.same[i.i], 0) else coalesce(d.below[i.i] + (case when d.vals[i.i] = v then 0 else d.same[i.i] end), 0) end)
             + case when d.vals[i.i] = v then 0.5 * d.same[i.i] else 0 end) / nullif(d.n, 0))::numeric) end,
           'median', d.median)
  from etl.web_dist d cross join lateral (select nullif(width_bucket(v, d.vals), 0) as i) i
  where d.scope = p_scope and d.key = p_key and d.metric = p_metric;
$function$;

create or replace function public.web_company_position(krs text[])
returns json
language sql
stable security definer
set search_path to 'public'
as $function$
with
me as (
  select w.*, left(w.primary_code, 2) as division
  from etl.web_entity w
  where w.krs = any(web_company_position.krs[1:8]::bpchar[])
)
select coalesce(json_agg(json_build_object(
  'krs', me.krs, 'division', me.division, 'woj', me.woj,
  'board', me.board, 'shareholders', me.shareholders, 'corp_holders', me.corp_holders,
  'subsidiaries', me.subsidiaries, 'pkd_count', me.pkd_count, 'has_proxy', me.has_proxy,
  'groups', (select coalesce(json_agg(json_build_object('scope', s.scope, 'key', s.key, 'n', c.n, 'metrics', json_build_object(
       'capital', coalesce(public.web_dist_pct(s.scope, s.key, 'capital', case when me.capital > 0 then me.capital::float8 end), none.j),
       'age', coalesce(public.web_dist_pct(s.scope, s.key, 'age', me.registered_at - date '1970-01-01', true), none.j),
       'board', coalesce(public.web_dist_pct(s.scope, s.key, 'board', nullif(me.board, 0)), none.j),
       'shareholders', coalesce(public.web_dist_pct(s.scope, s.key, 'shareholders', nullif(me.shareholders, 0)), none.j))) order by s.i), '[]'::json)
     from (values (1, 'division', me.division), (2, 'woj', me.woj), (3, 'all', 'all')) s(i, scope, key)
     join etl.web_dist c on c.scope = s.scope and c.key = s.key and c.metric = 'all'
     cross join (select '{"pct": null, "median": null}'::json as j) none)
)), '[]'::json)
from me;
$function$;

create or replace function public.refresh_web_dist()
returns void
language plpgsql security definer
set search_path to 'public'
as $function$
begin
  create temp table _dist on commit drop as
  with b as (
    select case when grouping(left(primary_code, 2)) = 0 then 'division' when grouping(woj) = 0 then 'woj' else 'all' end as scope,
           coalesce(case when grouping(left(primary_code, 2)) = 0 then left(primary_code, 2) when grouping(woj) = 0 then woj else 'all' end, '') as key,
           x.metric, x.v, count(*) as same
    from etl.web_entity w
    cross join lateral (values ('all', 0::float8), ('capital', case when w.capital > 0 then w.capital::float8 end),
      ('age', (w.registered_at - date '1970-01-01')::float8), ('board', nullif(w.board, 0)::float8), ('shareholders', nullif(w.shareholders, 0)::float8)) x(metric, v)
    where x.v is not null
    group by grouping sets ((left(primary_code, 2), x.metric, x.v), (woj, x.metric, x.v), (x.metric, x.v))
  ),
  c as (select *, sum(same) over (partition by scope, key, metric order by v) - same as below from b where key <> '')
  select scope, key, metric, sum(same)::bigint as n, null::float8 as median, array_agg(v order by v) as vals,
         array_agg(below::bigint order by v) as below, array_agg(same order by v) as same
  from c group by 1, 2, 3;
  -- mediana jak percentile_cont(0.5): średnia z dwóch środkowych wartości
  update _dist d set median = (d.vals[width_bucket((d.n - 1) / 2, d.below)] + d.vals[width_bucket(d.n / 2, d.below)]) / 2 where true;
  update _dist d set median = (current_date - date '1970-01-01' - d.median) / 365.25 where d.metric = 'age';
  insert into etl.web_dist as t select * from _dist
  on conflict (scope, key, metric) do update set n = excluded.n, median = excluded.median, vals = excluded.vals, below = excluded.below, same = excluded.same
  where (t.n, t.median, t.vals, t.below, t.same) is distinct from (excluded.n, excluded.median, excluded.vals, excluded.below, excluded.same);
  drop table _dist;
end;
$function$;

create or replace function public.refresh_web_facets()
returns void
language plpgsql security definer
set search_path to 'public'
as $function$
begin
  insert into etl.web_facets as t (key, total, facets)
  select k.key, c.total, c.facets
  from (
    select '' as key, 'true' as cond
    union all select 'woj:' || x.woj, format('w.woj = %L', x.woj) from (select distinct woj from etl.web_entity where woj <> '') x
    union all select 'pkd:' || x.s, format('w.section = %L', x.s) from (select distinct section s from etl.web_entity where section is not null) x
    union all select 'pkd:' || x.d, format('w.primary_code like %L', x.d || '%') from (select distinct left(primary_code, 2) d from etl.web_entity where primary_code is not null) x
  ) k cross join lateral public.web_facets_calc(k.cond, null) c
  on conflict (key) do update set total = excluded.total, facets = excluded.facets;
end;
$function$;

CREATE OR REPLACE FUNCTION public.refresh_web_meta()
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  t timestamptz;
  segs jsonb;
begin
  perform public.refresh_web_entity();
  perform public.refresh_web_facets();
  perform public.refresh_web_dist();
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

create or replace function public.web_list(
  woj text default null, city text default null, pkd text default null,
  has_fin boolean default false, active_only boolean default false,
  ord text default 'revenue', lim integer default 300)
returns json
language plpgsql
stable security definer
set search_path to 'public'
as $function$
declare
  cond text := 'true';
  ordsql text;
  total bigint;
  sections json;
  page uuid[];
begin
  if woj is not null then cond := cond || format(' and w.woj = %L', lower(woj)); end if;
  if city is not null then cond := cond || format(' and w.city = %L', upper(city)); end if;
  if pkd ~ '^[A-Z]$' then cond := cond || format(' and w.section = %L', pkd);
  elsif pkd is not null then cond := cond || format(' and w.primary_code like %L', pkd || '%'); end if;
  if active_only then cond := cond || ' and w.status <> ''deregistered'''; end if;
  if has_fin then cond := cond || ' and w.has_fin'; end if;
  if ord = 'capital' then cond := cond || ' and w.capital > 0'; end if;
  if ord in ('oldest', 'newest') then cond := cond || ' and w.registered_at is not null'; end if;
  ordsql := case ord when 'capital' then 'w.capital desc nulls last, ' when 'oldest' then 'w.registered_at asc nulls last, '
                     when 'newest' then 'w.registered_at desc nulls last, ' when 'revenue' then 'w.revenue desc nulls last, ' else '' end || 'ltrim(w.name_norm)';
  execute 'select coalesce(sum(n), 0), coalesce(json_agg(json_build_array(section, n) order by n desc) filter (where section is not null), ''[]''::json)
           from (select w.section, count(*) as n from etl.web_entity w where ' || cond || ' group by w.section) s' into total, sections;
  execute format('select array(select w.id from etl.web_entity w where %s order by %s limit %s)', cond, ordsql,
                 least(greatest(coalesce(lim, 300), 1), 500)) into page;
  return json_build_object('total', total, 'sections', sections, 'rows', public.web_company_rows(page));
end;
$function$;

revoke all on function public.web_name_core(text), public.web_filter_sql(jsonb), public.web_filter(jsonb, uuid[]), public.web_text_hits(text),
  public.web_facets_calc(text, uuid[]), public.web_dist_pct(text, text, text, double precision, boolean),
  public.refresh_web_dist(), public.refresh_web_facets(), public.refresh_web_entity(), public.refresh_web_meta() from public, anon, authenticated;

-- wypełnienie nowych kolumn i tabel od razu, żeby wyszukiwanie nie czekało na przebieg ETL
update etl.web_entity w set name_n = x.n, name_core = public.web_name_core(x.n)
from (select id, regexp_replace(btrim(name_norm), '\s+', ' ', 'g') as n from etl.web_entity) x
where x.id = w.id and w.name_n is null;
create index if not exists web_entity_name_trgm on etl.web_entity using gin (name_n extensions.gin_trgm_ops);
create index if not exists web_entity_krs on etl.web_entity (krs);
create index if not exists web_entity_capital on etl.web_entity (capital desc nulls last);
create index if not exists web_entity_newest on etl.web_entity (registered_at desc nulls last);
create index if not exists web_entity_oldest on etl.web_entity (registered_at);
create index if not exists web_entity_subs on etl.web_entity (subsidiaries desc);
create index if not exists web_entity_section on etl.web_entity (section);
create index if not exists web_entity_city on etl.web_entity (city);
analyze etl.web_entity;
select public.refresh_web_facets();
select public.refresh_web_dist();
