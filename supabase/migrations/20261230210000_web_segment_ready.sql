-- Statystyki dużych miast i branż (strony /region/…/warszawa, /pkd/47) policzone z góry.
-- Liczone na żądanie czytały z dysku nawet 140 tys. spółek i przekraczały limit 5 s, czyli strona dawała błąd 500.
create table if not exists etl.web_segment_ready (
  key      text primary key,         -- etl.segment_key(filtry)
  n        integer not null,
  data     json not null,
  built_at timestamptz not null default now()
);
alter table etl.web_segment_ready enable row level security;
revoke all on table etl.web_segment_ready from public;

-- Klucz tylko dla samego miasta z województwem albo samego jednego kodu PKD; inne zestawy filtrów liczymy na żądanie.
create or replace function etl.segment_key(p jsonb) returns text language sql immutable set search_path to 'public' as $$
  select case array(select jsonb_object_keys(p) order by 1)
    when array['city', 'woj'] then case when p->>'woj' <> '' and p->>'city' <> '' and p->>'woj' not like '%,%' then 'city|' || lower(p->>'woj') || '|' || upper(p->>'city') end
    when array['pkd'] then case when p->>'pkd' <> '' and p->>'pkd' not like '%,%' then 'pkd|' || (p->>'pkd') end
  end;
$$;

-- Dotychczasowa treść web_segments dla jednego zestawu filtrów, bez zmian.
do $$
declare
  d text := pg_get_functiondef('public.web_segments(jsonb)'::regprocedure);
  a int := position('select seg.i, (' in d);
  b int := position(E'\n  ) as stats' in d);
begin
  if to_regprocedure('etl.segment_calc(jsonb)') is not null then return; end if;
  if a = 0 or b < a then raise exception 'web_segments: inna treść niż oczekiwana'; end if;
  execute 'create function etl.segment_calc(p jsonb) returns json language sql stable security definer set search_path to ''public'' as $f$'
    || replace(substr(d, a + 15, b - a - 15), 'seg.p', 'p') || E'\n$f$';
end $$;
revoke all on function etl.segment_calc(jsonb) from public;

create or replace function public.web_segments(segs jsonb) returns json language sql stable security definer set search_path to 'public' as $$
  select coalesce(json_agg(coalesce(
           (select r.data from etl.web_segment_ready r where r.key = etl.segment_key(seg.p - 'q') and r.built_at > now() - interval '7 days'),
           etl.segment_calc(seg.p)) order by seg.i), '[]'::json)
  from jsonb_array_elements(case when jsonb_typeof(segs) = 'array' then segs else '[]'::jsonb end) with ordinality as seg(p, i)
  where seg.i <= 4;
$$;

-- Najpierw najdawniej liczone; max_keys pozwala policzyć część.
create or replace function etl.refresh_segments(max_keys integer default 1000, min_size integer default 5000) returns integer
language plpgsql security definer set search_path to 'public' as $$
declare r record; c integer := 0;
begin
  for r in
    select g.p, etl.segment_key(g.p) as key, g.n
    from (
      select jsonb_build_object('woj', woj, 'city', city) as p, count(*)::integer as n from etl.web_entity where woj <> '' and city <> '' group by woj, city having count(*) >= min_size
      union all
      select jsonb_build_object('pkd', section), count(*)::integer from etl.web_entity where section is not null group by section having count(*) >= min_size
      union all
      select jsonb_build_object('pkd', left(primary_code, l)), count(*)::integer from etl.web_entity, unnest(array[2, 4, 5, 7]) l
      where primary_code is not null group by left(primary_code, l) having count(*) >= min_size
    ) g left join etl.web_segment_ready s on s.key = etl.segment_key(g.p)
    order by s.built_at nulls first, g.n desc limit max_keys
  loop
    insert into etl.web_segment_ready (key, n, data, built_at) values (r.key, r.n, etl.segment_calc(r.p), clock_timestamp())
    on conflict (key) do update set n = excluded.n, data = excluded.data, built_at = excluded.built_at;
    c := c + 1;
  end loop;
  return c;
end $$;
revoke all on function etl.refresh_segments(integer, integer) from public;
grant execute on function etl.refresh_segments(integer, integer) to etl_worker;
