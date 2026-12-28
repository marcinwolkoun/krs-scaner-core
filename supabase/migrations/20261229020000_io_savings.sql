-- Mniej odczytów z dysku. Pomiar z 28.12: samo szukanie zanonimizowanych osób spółki (msig.reveal) przeglądało
-- całą tabelę powiązań przy każdym wywołaniu, bo indeksy po spółce były tylko dla powiązań trwających.
create index if not exists rel_target_all_idx on public.relationship (target_entity_id);

-- Strona upadłości: gotowe liczby z ostatniego przeliczenia zamiast sumowania całej tabeli przy każdym wejściu.
create table if not exists etl.web_status_agg (
  woj text not null,
  div text not null,   -- dział PKD, pusty = nie wskazano
  n   integer not null,
  b   integer not null,
  l   integer not null,
  s   integer not null,
  primary key (woj, div)
);
alter table etl.web_status_agg enable row level security;
create index if not exists web_entity_proceeding on etl.web_entity (status_since desc, krs) include (status, woj, primary_code) where status_since is not null;

create or replace function etl.refresh_status_agg() returns void language sql security definer set search_path to 'public' as $$
  -- wiersze, których już nie ma, zostają z zerami
  update etl.web_status_agg set n = 0, b = 0, l = 0, s = 0;
  insert into etl.web_status_agg (woj, div, n, b, l, s)
  select coalesce(w.woj, ''), coalesce(left(w.primary_code, 2), ''), count(*),
         count(*) filter (where w.status = 'in_bankruptcy'),
         count(*) filter (where w.status = 'in_liquidation'),
         count(*) filter (where w.status = 'in_restructuring')
  from etl.web_entity w group by 1, 2
  on conflict (woj, div) do update set n = excluded.n, b = excluded.b, l = excluded.l, s = excluded.s;
$$;
revoke all on function etl.refresh_status_agg() from public;
grant execute on function etl.refresh_status_agg() to etl_worker;

create or replace function public.web_distress(kind text default null, woj text default null, pkd text default null, lim integer default 100)
returns json language plpgsql stable security definer set search_path to 'public' as $$
declare
  k text := nullif(kind, '');
  v text := lower(nullif(woj, ''));
  d text := nullif(pkd, '');
  r json;
begin
  if k is not null and k not in ('in_bankruptcy', 'in_liquidation', 'in_restructuring') then k := null; end if;
  with g as (
    select a.woj, a.div, a.n, a.b, a.l, a.s from etl.web_status_agg a
  ), top as materialized (
    select w.id, w.woj, w.primary_code, w.status::text as status, w.status_since, w.krs
    from etl.web_entity w
    where w.status_since is not null and w.status::text in ('in_bankruptcy', 'in_liquidation', 'in_restructuring')
      and (k is null or w.status::text = k) and (v is null or w.woj = v) and (d is null or left(w.primary_code, 2) = d)
    order by w.status_since desc, w.krs limit least(greatest(coalesce(lim, 100), 1), 200)
  )
  select json_build_object(
    'total', (select json_build_array(coalesce(sum(n), 0), coalesce(sum(b), 0), coalesce(sum(l), 0), coalesce(sum(s), 0)) from g where (v is null or g.woj = v) and (d is null or g.div = d)),
    'woj', (select coalesce(json_agg(json_build_array(x.woj, x.n, x.b, x.l, x.s) order by x.woj), '[]') from (select g.woj, sum(n) n, sum(b) b, sum(l) l, sum(s) s from g where g.woj <> '' and (d is null or g.div = d) group by 1 having sum(n) >= 50) x),
    'div', (select coalesce(json_agg(json_build_array(x.div, x.n, x.b, x.l, x.s) order by x.div), '[]') from (select g.div, sum(n) n, sum(b) b, sum(l) l, sum(s) s from g where g.div <> '' and (v is null or g.woj = v) group by 1 having sum(n) >= 50) x),
    'rows', (select coalesce(json_agg(json_build_array(e.krs, e.slug, e.name, e.city, t.woj, left(t.primary_code, 2), t.status, t.status_since) order by t.status_since desc, t.krs), '[]')
             from top t join entity e on e.id = t.id)
  ) into r;
  return r;
end;
$$;

do $$
declare d text := pg_get_functiondef('public.refresh_web_meta()'::regprocedure);
begin
  if position('refresh_status_agg' in d) = 0 then
    if position('  perform public.refresh_web_entity();' in d) = 0 then raise exception 'refresh_web_meta: inna treść niż oczekiwana'; end if;
    execute replace(d, '  perform public.refresh_web_entity();', '  perform public.refresh_web_entity();' || chr(10) || '  perform etl.refresh_status_agg();');
  end if;
end $$;
select etl.refresh_status_agg();
