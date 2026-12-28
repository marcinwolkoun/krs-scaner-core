-- Sprawozdania finansowe z działu 3 odpisu KRS: ostatni złożony okres i termin pierwszego brakującego.
alter table public.entity
  add column if not exists fs_count smallint,
  add column if not exists fs_last_end date,
  add column if not exists fs_last_filed date,
  add column if not exists fs_covered_to date;
comment on column public.entity.fs_count is 'Liczba wzmianek o złożonych rocznych sprawozdaniach (dział 3 odpisu KRS); null = jeszcze nie odczytano, 0 = brak wzmianek.';
comment on column public.entity.fs_covered_to is 'Koniec okresu rozliczonego sprawozdaniem albo wzmianką o braku obowiązku; null przy fs_count > 0 = okres nieczytelny.';
alter table etl.web_entity add column if not exists fs_due date;
comment on column etl.web_entity.fs_due is 'Termin złożenia pierwszego sprawozdania, którego nie ma w KRS; null = nie wiadomo albo brak stałego obowiązku.';

-- Zatwierdzenie do 6 miesięcy po końcu roku obrotowego i 15 dni na złożenie; ta sama reguła co filingDeadline na stronie.
create or replace function etl.fs_due(form text, status text, registered date, n smallint, covered date) returns date
language sql immutable parallel safe as $$
  select case when n is null or (n > 0 and covered is null) or registered is null or status in ('deregistered', 'suspended')
      or form not in ('sp_zoo', 'sa', 'psa', 'ska', 'cooperative') then null
    else (((case when covered is not null then (covered + 1 + interval '12 months')::date
      -- spółka z drugiej połowy roku może połączyć pierwszy rok z następnym
      else make_date(extract(year from registered)::int + case when extract(month from registered) > 6 then 2 else 1 end, 1, 1) end)
      + interval '6 months')::date - 1 + 15) end
$$;
revoke all on function etl.fs_due(text, text, date, smallint, date) from public;
grant execute on function etl.fs_due(text, text, date, smallint, date) to etl_worker;

do $$
declare
  d text;
begin
  d := pg_get_functiondef('etl.load_krs_extract(jsonb)'::regprocedure);
  if position('fs_covered_to' in d) = 0 then
    if position('website, email, last_synced_at)' in d) = 0 or position('e->>''website'', e->>''email'', now())' in d) = 0
       or position('email = excluded.email, last_synced_at = now()' in d) = 0 then raise exception 'load_krs_extract: nie znaleziono miejsca na zmianę'; end if;
    d := replace(d, 'website, email, last_synced_at)', 'website, email, fs_count, fs_last_end, fs_last_filed, fs_covered_to, last_synced_at)');
    d := replace(d, 'e->>''website'', e->>''email'', now())',
      'e->>''website'', e->>''email'', least((e->>''fs_count'')::int, 32767), (e->>''fs_last_end'')::date, (e->>''fs_last_filed'')::date, (e->>''fs_covered_to'')::date, now())');
    -- odczyt bez wzmianek (starsza wersja programu) nie kasuje znanych
    d := replace(d, 'email = excluded.email, last_synced_at = now()', 'email = excluded.email, last_synced_at = now(),
    fs_count = coalesce(excluded.fs_count, entity.fs_count),
    fs_last_end = case when excluded.fs_count is null then entity.fs_last_end else excluded.fs_last_end end,
    fs_last_filed = case when excluded.fs_count is null then entity.fs_last_filed else excluded.fs_last_filed end,
    fs_covered_to = case when excluded.fs_count is null then entity.fs_covered_to else excluded.fs_covered_to end');
    execute d;
  end if;

  d := pg_get_functiondef('public.refresh_web_entity()'::regprocedure);
  if position('fs_due' in d) = 0 then
    if position('status_since, pkd_all)' in d) = 0 or position('e.status_since, pa.codes' in d) = 0 or position('pkd_all = excluded.pkd_all' in d) = 0
       or position('t.status_since, t.pkd_all)' in d) = 0 or position('excluded.status_since, excluded.pkd_all)' in d) = 0 then raise exception 'refresh_web_entity: nie znaleziono miejsca na zmianę'; end if;
    d := replace(d, 't.status_since, t.pkd_all)', 't.status_since, t.pkd_all, t.fs_due)');
    d := replace(d, 'excluded.status_since, excluded.pkd_all)', 'excluded.status_since, excluded.pkd_all, excluded.fs_due)');
    d := replace(d, 'gmina, status_since, pkd_all)', 'gmina, status_since, pkd_all, fs_due)');
    d := replace(d, 'e.status_since, pa.codes', 'e.status_since, pa.codes, etl.fs_due(e.legal_form::text, e.status::text, e.registered_at, e.fs_count, e.fs_covered_to)');
    d := replace(d, 'pkd_all = excluded.pkd_all', 'pkd_all = excluded.pkd_all, fs_due = excluded.fs_due');
    execute d;
  end if;

  d := pg_get_functiondef('public.web_filter_sql(jsonb)'::regprocedure);
  if position('fs_due' in d) = 0 then
    if position('  if p->>''rev_min''' in d) = 0 then raise exception 'web_filter_sql: nie znaleziono miejsca na zmianę'; end if;
    -- 30 dni zapasu, bo sąd wpisuje wzmiankę z opóźnieniem
    d := replace(d, '  if p->>''rev_min''', '  c := c || case p->>''fs''
    when ''late'' then array[''w.fs_due < current_date - 30'']
    when ''late2'' then array[''w.fs_due < (current_date - 30 - interval ''''1 year'''')::date'']
    when ''current'' then array[''w.fs_due >= current_date - 30'']
    else array[]::text[] end;
  if p->>''rev_min''');
    execute d;
  end if;
end $$;
