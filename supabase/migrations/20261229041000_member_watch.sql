-- Obserwowane spółki zapisane na koncie (na wyraźne kliknięcie użytkownika), żeby były na każdym urządzeniu.
-- Tylko numery KRS, nazwy folderów i filtry; własne notatki zostają w przeglądarce.
-- Kolumna w etl.member: usunięcie konta kasuje ją razem z wierszem. Panel właściciela jej nie zwraca.
alter table etl.member add column if not exists watch jsonb;
alter table etl.member add column if not exists watch_at timestamptz;

-- Zablokowany wpis zostaje po usunięciu konta (user_id = null), ale bez list.
create or replace function etl.member_watch_clear() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if new.user_id is null then new.watch := null; new.watch_at := null; end if;
  return new;
end $$;
revoke execute on function etl.member_watch_clear() from public;
create or replace trigger ks_member_watch_clear before update of user_id on etl.member
  for each row execute function etl.member_watch_clear();

create or replace function public.web_member_watch() returns json
language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  if not etl.is_member() then raise exception 'brak dostępu' using errcode = '42501'; end if;
  return (select json_build_object('data', m.watch, 'at', m.watch_at) from etl.member m where m.user_id = auth.uid());
end $$;
revoke execute on function public.web_member_watch() from public, anon;
grant execute on function public.web_member_watch() to authenticated;

-- d = null czyści listy zapisane na koncie.
create or replace function public.web_member_watch_set(d jsonb) returns json
language plpgsql security definer set search_path = pg_catalog as $$
declare
  t timestamptz := case when d is null or jsonb_typeof(d) = 'null' then null else now() end;
begin
  if not etl.is_member() then raise exception 'brak dostępu' using errcode = '42501'; end if;
  if t is not null and (jsonb_typeof(d) <> 'object' or length(d::text) > 200000
      or exists (select 1 from jsonb_object_keys(d) k where k not in ('main', 'folders', 'filters'))) then
    raise exception 'nieprawidłowe dane' using errcode = '22023';
  end if;
  update etl.member set watch = case when t is null then null else d end, watch_at = t where user_id = auth.uid();
  return json_build_object('at', t);
end $$;
revoke execute on function public.web_member_watch_set(jsonb) from public, anon;
grant execute on function public.web_member_watch_set(jsonb) to authenticated;
