-- Najczęstsze słowa w nazwach („stowarzyszenie”, „fundacja”, „przedsiębiorstwo”): pierwsza strona wyników
-- policzona z góry przy odświeżaniu strony. Na żądanie takie zapytanie czyta z dysku kilkanaście tysięcy wierszy.
create table if not exists etl.web_common_query (
  q        text primary key,   -- po normalize_text
  lim      integer not null,
  built_at timestamptz not null default now(),
  data     json not null
);
alter table etl.web_common_query enable row level security;

create or replace function etl.common_query(p jsonb) returns json language sql stable security definer set search_path to 'public' as $$
  -- samo słowo, pierwsza strona, domyślna kolejność; po 12 godzinach bez odświeżenia liczymy na nowo
  select c.data from etl.web_common_query c
  where p - 'q' - 'lim' - 'off' = '{}'::jsonb and coalesce((p->>'off')::int, 0) = 0
    and c.q = btrim(regexp_replace(coalesce(public.normalize_text(p->>'q'), ''), '\s+', ' ', 'g'))
    and c.lim = coalesce((p->>'lim')::int, 50) and c.built_at > now() - interval '12 hours'
$$;

create or replace function etl.refresh_common_queries(cnt integer default 40, page_size integer default 50) returns integer language plpgsql security definer set search_path to 'public' as $$
declare w text; k integer := 0;
begin
  for w in
    select n.word from (select n.word, n.n from etl.name_word n where length(n.word) >= 4 order by n.n desc limit cnt) n
    union select x from unnest(array['ochotnicza straz pozarna', 'spoldzielnia mieszkaniowa', 'klub sportowy', 'kolko rolnicze', 'zwiazek zawodowy']) x
  loop
    -- pole „fresh” omija gotowy wynik
    insert into etl.web_common_query (q, lim, built_at, data)
    values (w, page_size, now(), public.web_query(jsonb_build_object('q', w, 'lim', page_size, 'off', 0, 'fresh', true)))
    on conflict (q) do update set lim = excluded.lim, built_at = excluded.built_at, data = excluded.data;
    k := k + 1;
  end loop;
  return k;
end $$;
revoke all on function etl.common_query(jsonb), etl.refresh_common_queries(integer, integer) from public;
grant execute on function etl.common_query(jsonb), etl.refresh_common_queries(integer, integer) to etl_worker;

do $$
declare d text := pg_get_functiondef('public.web_query(jsonb)'::regprocedure);
begin
  if position('etl.common_query' in d) = 0 then
    if position('  -- trafienia liczone raz' in d) = 0 then raise exception 'web_query: inna treść niż oczekiwana'; end if;
    execute replace(d, '  -- trafienia liczone raz', '  if hasq then
    metrics := etl.common_query(p);
    if metrics is not null then return metrics; end if;
  end if;
  -- trafienia liczone raz');
  end if;
  d := pg_get_functiondef('public.refresh_web_meta()'::regprocedure);
  if position('refresh_common_queries' in d) = 0 then
    if position('  perform etl.refresh_name_words();' in d) = 0 then raise exception 'refresh_web_meta: inna treść niż oczekiwana'; end if;
    execute replace(d, '  perform etl.refresh_name_words();', '  perform etl.refresh_name_words();' || chr(10) || '  perform etl.refresh_common_queries();');
  end if;
end $$;
