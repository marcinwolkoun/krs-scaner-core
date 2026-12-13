-- Konto bazy dla workera ETL uruchamianego w GitHub Actions.
-- Nie ma stałego hasła: funkcja Edge `etl-credentials` po weryfikacji tokenu OIDC GitHuba
-- (to repozytorium, gałąź main, workflow daily.yml) ustawia losowe hasło ważne 2 godziny.
-- Uprawnienia: tylko dane rejestrowe (public) i tabele ETL (etl), bez kont użytkowników
-- (auth, watchlist, wyceny, grupy porównawcze, alerty) i bez prawa do DDL.

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'etl_worker') then
    create role etl_worker login bypassrls connection limit 4 password null;
  end if;
end $$;

grant usage on schema public, etl, extensions to etl_worker;
grant select, insert, update, delete on all tables in schema public to etl_worker;
grant select, insert, update, delete on all tables in schema etl to etl_worker;
grant usage, select on all sequences in schema public, etl to etl_worker;
grant execute on all functions in schema public, etl to etl_worker;

-- Dane użytkowników portalu: poza zasięgiem workera.
revoke all on public.watchlist_item, public.alert_delivery, public.valuation,
              public.peer_group, public.peer_group_member from etl_worker;
-- Skrót tokenu kanału etl-ingest i inne ustawienia: tylko odczyt.
revoke insert, update, delete on etl.app_setting from etl_worker;

alter default privileges in schema public grant select, insert, update, delete on tables to etl_worker;
alter default privileges in schema etl grant select, insert, update, delete on tables to etl_worker;
alter default privileges in schema public, etl grant usage, select on sequences to etl_worker;

-- Wyłączenie dostępu w każdej chwili: alter role etl_worker nologin;
