-- Filtr gminy oraz początku upadłości, likwidacji i restrukturyzacji w wyszukiwarce.

-- KRS zapisuje tę samą gminę różnie: „WARSZAWA”, „M.ST. WARSZAWA”, „M. KRAKÓW”, „WARSZAWA-CENTRUM”, „POZNAŃ-STARE MIASTO”.
create or replace function etl.gmina_name(m text) returns text
language sql immutable parallel safe set search_path to '' as $$
  select case
    when x like '%warszaw%' then 'warszawa'
    when x ~ '^(poznań|wrocław|kraków|łódź)\s*-' then substring(x from '^[a-ząćęłńóśźż]+')
    when x !~ '[a-ząćęłńóśźż]{2}' then null
    else x end
  from (select btrim(regexp_replace(regexp_replace(regexp_replace(regexp_replace(lower(btrim(m)),
          '^(m\s*[.,]|miasto\s|gmina\s)\s*', ''), '\s+m\.$', ''), '\s*-\s*', '-', 'g'), '\s+', ' ', 'g')) as x) t
$$;

alter table etl.web_entity add column if not exists gmina text;
alter table etl.web_entity add column if not exists status_since date;
create index if not exists web_entity_gmina on etl.web_entity (woj, gmina);
create index if not exists web_entity_since on etl.web_entity (status_since) where status_since is not null;

do $do$
declare d text := pg_get_functiondef('public.refresh_web_entity()'::regprocedure);
begin
  if position('gmina' in d) = 0 then
    d := replace(d, 'has_proxy, name_n, name_core)' || E'\n  with', 'has_proxy, name_n, name_core, gmina, status_since)' || E'\n  with');
    d := replace(d, 'nn.n, public.web_name_core(nn.n)', 'nn.n, public.web_name_core(nn.n), etl.gmina_name(e.municipality), e.status_since');
    d := replace(d, 'name_core = excluded.name_core', 'name_core = excluded.name_core, gmina = excluded.gmina, status_since = excluded.status_since');
    d := replace(d, 't.name_n, t.name_core)', 't.name_n, t.name_core, t.gmina, t.status_since)');
    d := replace(d, 'excluded.name_n, excluded.name_core)', 'excluded.name_n, excluded.name_core, excluded.gmina, excluded.status_since)');
    if (length(d) - length(replace(d, 'status_since', ''))) / length('status_since') <> 6 then
      raise exception 'refresh_web_entity: nieoczekiwana treść funkcji';
    end if;
    execute d;
  end if;

  d := pg_get_functiondef('public.web_filter_sql(jsonb)'::regprocedure);
  if position('gmina' in d) = 0 then
    d := replace(d, $x$  if nullif(p->>'city', '') is not null$x$,
$x$  if nullif(p->>'gmina', '') is not null then c := c || format('w.gmina = %L', etl.gmina_name(p->>'gmina')); end if;
  -- upadłość, likwidacja albo restrukturyzacja trwająca od najwyżej tylu dni
  if p->>'since_days' is not null then c := c || format('w.status_since >= current_date - %s', (p->>'since_days')::int); end if;
  if nullif(p->>'city', '') is not null$x$);
    if position('since_days' in d) = 0 then raise exception 'web_filter_sql: nieoczekiwana treść funkcji'; end if;
    execute d;
  end if;
end;
$do$;

-- Gminy województwa z liczbą spółek; pojedyncze zapisy (literówki z odpisów) pomijamy.
create or replace function public.web_gminy(p_woj text) returns json
language sql stable security definer set search_path to 'public' as $$
  select coalesce(json_agg(json_build_array(g, n) order by g collate "pl-x-icu"), '[]'::json)
  from (select w.gmina as g, count(*) as n from etl.web_entity w
        where w.woj = lower(p_woj) and w.gmina is not null group by w.gmina having count(*) > 1) x
$$;
revoke all on function public.web_gminy(text) from public;
grant execute on function public.web_gminy(text) to anon, authenticated, service_role;
