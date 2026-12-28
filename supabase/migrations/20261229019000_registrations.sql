-- Ile spółek powstaje: wpisy do KRS w miesiącach, tylko od miesiąca, od którego mamy komplet numerów.
-- Zakres KRS wczytujemy od najnowszych numerów w dół, a numery rosną z datą wpisu, więc granicą jest
-- najwyższy numer, którego jeszcze nie sprawdzono.
create table if not exists etl.web_coverage (
  id             smallint primary key default 1 check (id = 1),
  complete_from  date,          -- pierwszy pełny miesiąc; null = jeszcze żaden
  computed_at    timestamptz not null default now()
);
alter table etl.web_coverage enable row level security;

create or replace function etl.refresh_coverage() returns void language plpgsql security definer set search_path to 'public' as $$
declare
  low bigint := (select position from etl.backfill_cursor where name = 'krs');
  top bigint := (select position from etl.backfill_cursor where name = 'krs-od-najnowszych');
  hole bigint;
  d date;
begin
  if top is not null then
    hole := greatest(
      case when top > coalesce(low, 0) + 1 then top - 1 else 0 end,
      coalesce((select max(krs)::bigint from etl.krs_queue where done_at is null and reason = 'zakres' and attempts = 0), 0));
    if hole = 0 then d := date '2001-01-01';
    else
      -- daty w sąsiednich numerach się przeplatają (różne sądy), więc bierzemy późną datę z najbliższych 200
      select (date_trunc('month', percentile_disc(0.95) within group (order by registered_at)) + interval '1 month')::date into d
      from (select registered_at from entity where krs > lpad(hole::text, 10, '0')::bpchar and registered_at is not null order by krs limit 200) x;
    end if;
  end if;
  insert into etl.web_coverage (id, complete_from, computed_at) values (1, d, now())
  on conflict (id) do update set complete_from = excluded.complete_from, computed_at = excluded.computed_at;
end $$;
revoke all on function etl.refresh_coverage() from public;
grant execute on function etl.refresh_coverage() to etl_worker;

create or replace function public.web_registrations(p jsonb) returns json language plpgsql stable security definer set search_path to 'public' as $$
declare
  since date := (select complete_from from etl.web_coverage where id = 1);
  start date;
  r json;
begin
  if since is null or since > current_date then return json_build_object('from', null, 'months', '[]'::json); end if;
  start := greatest(since, (date_trunc('month', current_date) - interval '59 months')::date);
  select json_build_object('from', since, 'months', coalesce(json_agg(json_build_array(to_char(m.m, 'YYYY-MM'), coalesce(c.n, 0)) order by m.m), '[]'::json)) into r
  from generate_series(start, date_trunc('month', current_date)::date, interval '1 month') m(m)
  left join (select date_trunc('month', f.registered_at) as m, count(*) as n
             from public.web_filter(p - 'q' - 'status' - 'reg_from' - 'reg_to') f where f.registered_at >= start group by 1) c on c.m = m.m;
  return r;
end $$;
revoke all on function public.web_registrations(jsonb) from public;
grant execute on function public.web_registrations(jsonb) to anon, authenticated;

do $$
declare d text := pg_get_functiondef('public.refresh_web_meta()'::regprocedure);
begin
  if position('refresh_coverage' in d) > 0 then return; end if;
  if position('  perform public.refresh_web_entity();' in d) = 0 then raise exception 'refresh_web_meta: inna treść niż oczekiwana'; end if;
  execute replace(d, '  perform public.refresh_web_entity();', '  perform etl.refresh_coverage();' || chr(10) || '  perform public.refresh_web_entity();');
end $$;
