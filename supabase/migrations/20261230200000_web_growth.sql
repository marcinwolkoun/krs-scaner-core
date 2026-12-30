-- W których branżach i województwach przybywa spółek: wpisy do KRS w kolejnych okresach po 12 pełnych miesięcy.
-- Jeden wiersz na podklasę PKD i województwo; n[1] to ostatnie 12 miesięcy, n[2] poprzednie itd.
create table if not exists etl.web_growth (
  code     text not null,          -- podklasa PKD 2007, '' gdy KRS jej nie podaje
  woj      text not null,
  n        integer[] not null,
  until    date not null,          -- pierwszy dzień bieżącego, niepełnego miesiąca
  built_at timestamptz not null default now(),
  primary key (code, woj)
);
alter table etl.web_growth enable row level security;
revoke all on table etl.web_growth from public;

create or replace function etl.refresh_growth() returns integer language plpgsql security definer set search_path to 'public' as $$
declare
  until date := date_trunc('month', current_date)::date;
  since date := (select complete_from from etl.web_coverage where id = 1);
  years integer;
  rows integer;
begin
  -- tylko okresy, dla których mamy komplet numerów KRS; bez dwóch nie ma czego porównać
  years := least(5, extract(year from age(until, since))::integer);
  if years is null or years < 2 then return 0; end if;
  -- bez kasowania: strona czyta tylko wiersze z ostatniego liczenia (built_at)
  insert into etl.web_growth as t (code, woj, n, until, built_at)
  select g.code, g.woj, array_agg(coalesce(c.n, 0) order by k.k), until, now()
  from (select distinct coalesce(primary_code, '') as code, coalesce(woj, '') as woj from etl.web_entity
        where registered_at >= until - make_interval(years => years) and registered_at < until) g
  cross join generate_series(1, years) k(k)
  left join (
    select coalesce(primary_code, '') as code, coalesce(woj, '') as woj,
           extract(year from age(until - 1, date_trunc('month', registered_at)))::integer + 1 as k, count(*)::integer as n
    from etl.web_entity where registered_at >= until - make_interval(years => years) and registered_at < until
    group by 1, 2, 3
  ) c on c.code = g.code and c.woj = g.woj and c.k = k.k
  group by g.code, g.woj
  on conflict (code, woj) do update set n = excluded.n, until = excluded.until, built_at = excluded.built_at;
  get diagnostics rows = row_count;
  return rows;
end $$;
revoke all on function etl.refresh_growth() from public;
grant execute on function etl.refresh_growth() to etl_worker;

-- p: woj (małymi literami albo brak), level 'div' (działy) albo 'sub' (podklasy)
create or replace function public.web_growth(p jsonb default '{}') returns json language sql stable security definer set search_path to 'public' as $$
  with g as (
    select * from etl.web_growth where built_at = (select max(built_at) from etl.web_growth)
  ), x as (
    select case when p->>'level' = 'sub' then g.code else left(g.code, 2) end as code, u.k, sum(u.n)::integer as n
    from g, unnest(g.n) with ordinality u(n, k)
    where nullif(p->>'woj', '') is null or g.woj = lower(p->>'woj')
    group by 1, 2
  ), c as (select code, array_agg(n order by k) as n from x group by code
  ), w as (
    select woj, array_agg(n order by k) as n
    from (select g.woj, u.k, sum(u.n)::integer as n from g, unnest(g.n) with ordinality u(n, k) group by 1, 2) y group by woj)
  select json_build_object(
    'until', (select max(until) from g),
    'total', (select json_agg(n order by k) from (select k, sum(n)::integer as n from x group by k) t),
    'rows', (select coalesce(json_agg(json_build_array(c.code, coalesce(k.name, ''), coalesce(k.slug, ''), c.n) order by c.n[1] desc, c.code), '[]'::json)
             from c left join public.pkd_code k on k.version::text = '2007' and k.code = c.code
             -- przy podklasach pomijamy pojedyncze wpisy, z których nie da się nic wnioskować
             where p->>'level' is distinct from 'sub' or c.n[1] + c.n[2] >= 20),
    'woj', (select coalesce(json_agg(json_build_array(w.woj, w.n) order by w.n[1] desc, w.woj), '[]'::json) from w where w.woj <> ''));
$$;
revoke all on function public.web_growth(jsonb) from public;
grant execute on function public.web_growth(jsonb) to anon, authenticated;

do $$
declare d text := pg_get_functiondef('public.refresh_web_meta()'::regprocedure);
begin
  if position('refresh_growth' in d) > 0 then return; end if;
  if position('  perform etl.refresh_status_agg();' in d) = 0 then raise exception 'refresh_web_meta: inna treść niż oczekiwana'; end if;
  execute replace(d, '  perform etl.refresh_status_agg();', '  perform etl.refresh_status_agg();' || chr(10) || '  perform etl.refresh_growth();');
end $$;
select etl.refresh_growth();
