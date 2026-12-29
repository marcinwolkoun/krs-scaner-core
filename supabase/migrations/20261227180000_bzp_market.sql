-- Rynek zamówień publicznych: rankingi wykonawców i zamawiających oraz strona zamawiającego, z ogłoszeń BZP (etl.bzp_notice).
-- Gotowe zestawienia odświeża refresh_bzp_stats() na końcu każdego przebiegu `npm run bzp`. Bez kwot: zamawiający wpisują
-- je z błędami (brak przecinka, NIP w polu kwoty), więc sumy byłyby fałszywe. Liczymy ogłoszenia.
-- Nowe tabele i funkcje; web_company_bzp dostaje na końcu wiersza klucz zamawiającego.
set lock_timeout = '3s';

create table if not exists etl.bzp_company (
  nip bigint primary key, krs text not null, name text not null, city text, woj text
);
create table if not exists etl.bzp_company_stat (
  nip bigint not null, year smallint not null, div smallint not null, -- dział CPV (2 cyfry), 0 = brak kodu
  wins int not null, last date not null,
  primary key (nip, year, div)
);
create table if not exists etl.bzp_buyer (
  key bigint primary key, name text not null, city text
);
create table if not exists etl.bzp_buyer_stat (
  key bigint not null, year smallint not null, div smallint not null,
  notices int not null, last date not null,
  primary key (key, year, div)
);

-- Ten sam zamawiający mimo różnic w wielkości liter i znakach. Miejscowość rozróżnia np. szkoły o tej samej nazwie.
create or replace function etl.bzp_buyer_key(buyer text, city text)
returns bigint language sql immutable parallel safe
as $function$
  select ('x' || left(md5(btrim(regexp_replace(lower(coalesce(buyer, '')), '[^[:alnum:]]+', ' ', 'g')) || '|' ||
                          btrim(regexp_replace(lower(coalesce(city, '')), '[^[:alnum:]]+', ' ', 'g'))), 13))::bit(52)::bigint;
$function$;
create index if not exists bzp_notice_buyer_key on etl.bzp_notice (etl.bzp_buyer_key(buyer, buyer_city));

create or replace function public.refresh_bzp_stats()
returns json
language plpgsql security definer
set search_path to 'public'
set work_mem to '64MB'
as $function$
declare a int; b int; c int; d int;
begin
  insert into etl.bzp_company as t (nip, krs, name, city, woj)
  select distinct on (w.nip) w.nip, e.krs, e.name, e.city, lower(e.voivodeship)
  from (select distinct nip from etl.bzp_winner) w
  join public.entity e on e.nip = lpad(w.nip::text, 10, '0')::bpchar
  where e.krs is not null
  order by w.nip, (e.status::text = 'active') desc, e.krs desc
  on conflict (nip) do update set krs = excluded.krs, name = excluded.name, city = excluded.city, woj = excluded.woj
    where (t.krs, t.name, t.city, t.woj) is distinct from (excluded.krs, excluded.name, excluded.city, excluded.woj);
  get diagnostics a = row_count;

  insert into etl.bzp_company_stat as t (nip, year, div, wins, last)
  select w.nip, extract(year from n.published), case when n.cpv ~ '^\d\d' then left(n.cpv, 2)::smallint else 0 end, count(*), max(n.published)
  from etl.bzp_winner w join etl.bzp_notice n on n.id = w.notice_id
  group by 1, 2, 3
  on conflict (nip, year, div) do update set wins = excluded.wins, last = excluded.last
    where (t.wins, t.last) is distinct from (excluded.wins, excluded.last);
  get diagnostics b = row_count;

  insert into etl.bzp_buyer as t (key, name, city)
  select etl.bzp_buyer_key(buyer, buyer_city), mode() within group (order by btrim(buyer)), mode() within group (order by btrim(buyer_city))
  from etl.bzp_notice where buyer ~ '[[:alnum:]]' group by 1
  on conflict (key) do update set name = excluded.name, city = excluded.city
    where (t.name, t.city) is distinct from (excluded.name, excluded.city);
  get diagnostics c = row_count;

  insert into etl.bzp_buyer_stat as t (key, year, div, notices, last)
  select etl.bzp_buyer_key(buyer, buyer_city), extract(year from published), case when cpv ~ '^\d\d' then left(cpv, 2)::smallint else 0 end, count(*), max(published)
  from etl.bzp_notice where buyer ~ '[[:alnum:]]' group by 1, 2, 3
  on conflict (key, year, div) do update set notices = excluded.notices, last = excluded.last
    where (t.notices, t.last) is distinct from (excluded.notices, excluded.last);
  get diagnostics d = row_count;
  analyze etl.bzp_company; analyze etl.bzp_company_stat; analyze etl.bzp_buyer; analyze etl.bzp_buyer_stat;
  return json_build_object('companies', a, 'companyStats', b, 'buyers', c, 'buyerStats', d);
end
$function$;

-- p: kind = companies | buyers, year, cpv (dział), woj (tylko wykonawcy), q (fragment nazwy)
-- rows: wykonawcy [krs, nazwa, miasto, województwo, wygrane, ostatnia, główny dział]; zamawiający [klucz, nazwa, miasto, ogłoszenia, ostatnie, główny dział]
create or replace function public.web_bzp_ranking(p json)
returns json
language plpgsql stable security definer
set search_path to 'public'
as $function$
declare
  res json;
  buyers boolean := p->>'kind' = 'buyers';
  y smallint := case when p->>'year' ~ '^\d{4}$' then (p->>'year')::smallint end;
  c smallint := case when p->>'cpv' ~ '^\d{1,2}$' then (p->>'cpv')::smallint end;
  w text := lower(nullif(p->>'woj', ''));
  term text := '%' || replace(replace(replace(nullif(left(btrim(p->>'q'), 80), ''), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  cond text := case when y is not null then ' and s.year = $1' else '' end || case when c is not null then ' and s.div = $2' else '' end;
begin
  if buyers then
    execute format($q$
      with g as (select s.key, sum(s.notices) n, max(s.last) last from etl.bzp_buyer_stat s %s where true %s group by 1),
           top as (select g.*, row_number() over (order by g.n desc, g.last desc, g.key) rn from g order by rn limit 100)
      select json_build_object('total', (select count(*) from g), 'notices', (select coalesce(sum(n), 0) from g),
        'rows', coalesce((select json_agg(json_build_array(top.key::text, b.name, b.city, top.n, top.last,
          (select s.div from etl.bzp_buyer_stat s where s.key = top.key %s group by s.div order by sum(s.notices) desc, s.div limit 1)) order by rn)
          from top join etl.bzp_buyer b on b.key = top.key), '[]'::json)) $q$,
      case when term is not null then 'join etl.bzp_buyer f on f.key = s.key and f.name ilike $4' else '' end, cond, cond)
    into res using y, c, w, term;
  else
    execute format($q$
      with g as (select s.nip, sum(s.wins) n, max(s.last) last from etl.bzp_company_stat s join etl.bzp_company f on f.nip = s.nip where true %s %s group by 1),
           top as (select g.*, row_number() over (order by g.n desc, g.last desc, g.nip) rn from g order by rn limit 100)
      select json_build_object('total', (select count(*) from g), 'notices', null,
        'rows', coalesce((select json_agg(json_build_array(b.krs, b.name, b.city, b.woj, top.n, top.last,
          (select s.div from etl.bzp_company_stat s where s.nip = top.nip %s group by s.div order by sum(s.wins) desc, s.div limit 1)) order by rn)
          from top join etl.bzp_company b on b.nip = top.nip), '[]'::json)) $q$,
      cond, case when w is not null then ' and f.woj = $3' else '' end || case when term is not null then ' and f.name ilike $4' else '' end, cond)
    into res using y, c, w, term;
  end if;
  return json_build_object('from', (select min(day) from etl.bzp_day), 'to', (select max(day) from etl.bzp_day),
    'years', (select json_agg(x.year order by x.year desc) from (select distinct year from etl.bzp_buyer_stat) x), 'data', res);
end
$function$;

-- Strona zamawiającego. winners: [krs, nazwa, wygrane]; items: jak w web_company_bzp, na końcu wykonawcy z bazy [[krs, nazwa]…]
create or replace function public.web_bzp_buyer(p_key text)
returns json
language plpgsql stable security definer
set search_path to 'public'
as $function$
declare
  res json;
begin
  if p_key !~ '^\d{1,16}$' then return null; end if;
  with b as (select * from etl.bzp_buyer where key = p_key::bigint),
  n as materialized (select n.* from etl.bzp_notice n where etl.bzp_buyer_key(n.buyer, n.buyer_city) = p_key::bigint),
  st as (select * from etl.bzp_buyer_stat where key = p_key::bigint),
  win as (select w.nip, count(*) c, max(n.published) last from n join etl.bzp_winner w on w.notice_id = n.id group by 1)
  select json_build_object('key', b.key::text, 'name', b.name, 'city', b.city,
    'from', (select min(day) from etl.bzp_day), 'to', (select max(day) from etl.bzp_day),
    'total', (select count(*) from n), 'companies', (select count(*) from win),
    'years', (select json_agg(json_build_array(y, c) order by y) from (select year y, sum(notices) c from st group by 1) x),
    'cats', (select json_agg(json_build_array(d, c) order by c desc, d) from (select div d, sum(notices) c from st group by 1) x),
    'winners', coalesce((select json_agg(json_build_array(krs, name, c) order by c desc, last desc) from
       (select c.krs, c.name, win.c, win.last from win join etl.bzp_company c on c.nip = win.nip order by win.c desc, win.last desc limit 20) x), '[]'::json),
    'items', coalesce((select json_agg(json_build_array(x.object_id, x.published, x.title, x.buyer, x.buyer_city, x.cpv, x.value, x.winners, x.consortium, null,
         (select json_agg(json_build_array(c.krs, c.name) order by c.name) from etl.bzp_winner w join etl.bzp_company c on c.nip = w.nip where w.notice_id = x.id))
         order by x.published desc, x.id desc)
       from (select * from n order by published desc, id desc limit 50) x), '[]'::json))
  into res from b;
  return res;
end
$function$;

create or replace function public.web_company_bzp(p_nip text)
returns json
language plpgsql stable security definer
set search_path to 'public'
as $function$
declare
  res json;
begin
  if p_nip !~ '^\d{10}$' then return null; end if;
  select json_build_object(
    'from', (select min(day) from etl.bzp_day), 'to', (select max(day) from etl.bzp_day),
    'total', count(*),
    'items', coalesce(json_agg(json_build_array(x.object_id, x.published, x.title, x.buyer, x.buyer_city, x.cpv, x.value, x.winners, x.consortium, etl.bzp_buyer_key(x.buyer, x.buyer_city)::text)
                       order by x.published desc, x.id desc) filter (where x.rn <= 200), '[]'::json))
  into res
  from (select n.*, row_number() over (order by n.published desc, n.id desc) rn
        from etl.bzp_winner w join etl.bzp_notice n on n.id = w.notice_id where w.nip = p_nip::bigint) x;
  return res;
end
$function$;

revoke all on table etl.bzp_company, etl.bzp_company_stat, etl.bzp_buyer, etl.bzp_buyer_stat from public;
grant select, insert, update on etl.bzp_company, etl.bzp_company_stat, etl.bzp_buyer, etl.bzp_buyer_stat to etl_worker;
revoke all on function public.refresh_bzp_stats() from public, anon, authenticated;
grant execute on function public.refresh_bzp_stats() to etl_worker, service_role;
revoke all on function public.web_bzp_ranking(json), public.web_bzp_buyer(text) from public, authenticated;
grant execute on function public.web_bzp_ranking(json), public.web_bzp_buyer(text) to anon, service_role;
