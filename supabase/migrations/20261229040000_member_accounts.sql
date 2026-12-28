-- Konta użytkowników strony (Supabase Auth: Google, Apple, e-mail).
-- Samo „authenticated” nie daje dostępu: rejestracja w Supabase Auth jest technicznie otwarta,
-- więc dostęp ma tylko konto z wpisem w etl.member o stanie 'active'.
-- Tryb rejestracji: etl.app_setting 'signup_mode' = 'invite' (domyślnie: tylko zaproszone adresy)
-- albo 'open' (każdy, kto potwierdzi e-mail lub zaloguje się Google/Apple).
-- Użytkownik bez zaproszenia w trybie 'invite' jest odrzucany już przy zakładaniu wiersza w auth.users.
-- Użycie w funkcjach dla zalogowanych (SECURITY DEFINER, grant tylko dla authenticated):
--   if not etl.is_member() then raise exception 'brak dostępu' using errcode = '42501'; end if;

create table if not exists etl.member (
  email       text primary key check (email = lower(email) and position('@' in email) > 1),
  user_id     uuid unique,
  status      text not null default 'invited' check (status in ('invited', 'active', 'blocked')),
  invited_at  timestamptz not null default now(),
  joined_at   timestamptz,
  last_seen   timestamptz,
  note        text
);
alter table etl.member enable row level security;
revoke all on etl.member from public, anon, authenticated;

insert into etl.app_setting (key, value) values ('signup_mode', 'invite') on conflict (key) do nothing;

-- Bramka przy zakładaniu użytkownika (każda metoda logowania przechodzi przez insert do auth.users).
create or replace function etl.auth_user_gate() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  mode text := coalesce((select value from etl.app_setting where key = 'signup_mode'), 'invite');
  st text;
begin
  select m.status into st from etl.member m where m.email = lower(coalesce(new.email, ''));
  if st = 'blocked' then
    raise exception 'konto zablokowane' using errcode = 'P0001';
  end if;
  if st is not null or (mode = 'open' and coalesce(new.email, '') <> '') then
    return new;
  end if;
  raise exception 'konto tylko na zaproszenie' using errcode = 'P0001';
end $$;
revoke execute on function etl.auth_user_gate() from public;

-- Po założeniu (i po potwierdzeniu e-maila) łączymy użytkownika z zaproszeniem.
create or replace function etl.auth_user_link() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  mode text := coalesce((select value from etl.app_setting where key = 'signup_mode'), 'invite');
  addr text := lower(coalesce(new.email, ''));
begin
  if addr = '' or new.email_confirmed_at is null then
    return new;
  end if;
  if mode = 'open' then
    insert into etl.member (email, status) values (addr, 'invited') on conflict (email) do nothing;
  end if;
  update etl.member
     set user_id = new.id,
         status = case when status = 'invited' then 'active' else status end,
         joined_at = coalesce(joined_at, now())
   where email = addr and (user_id is null or user_id = new.id);
  return new;
end $$;
revoke execute on function etl.auth_user_link() from public;

create trigger ks_member_gate before insert on auth.users
  for each row execute function etl.auth_user_gate();
create trigger ks_member_link after insert or update of email_confirmed_at on auth.users
  for each row execute function etl.auth_user_link();

-- Czy zalogowany (wg JWT) ma aktywne konto na zaproszenie.
create or replace function etl.is_member() returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select coalesce(auth.uid() is not null and exists (
    select 1 from etl.member m join auth.users u on u.id = m.user_id
    where m.user_id = auth.uid() and m.status = 'active'
      and u.email_confirmed_at is not null
      and (u.banned_until is null or u.banned_until < now())
      and u.deleted_at is null), false);
$$;
revoke execute on function etl.is_member() from public;
-- Bez grantu dla authenticated: wołają ją tylko funkcje SECURITY DEFINER (właściciel postgres),
-- a schemat etl zostaje niedostępny dla kluczy strony.

-- Stan konta zalogowanego (strona woła tokenem użytkownika).
create or replace function public.web_member_status() returns json
language plpgsql security definer set search_path = pg_catalog as $$
declare
  ok boolean := etl.is_member();
begin
  if ok then
    update etl.member set last_seen = now()
     where user_id = auth.uid() and (last_seen is null or last_seen < now() - interval '1 hour');
  end if;
  return json_build_object('member', ok);
end $$;
revoke execute on function public.web_member_status() from public;
grant execute on function public.web_member_status() to authenticated, service_role;

-- Usunięcie własnego konta (RODO): kasuje użytkownika z auth.users i jego wpis (poza wpisem zablokowanym).
create or replace function public.web_member_delete_me() returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'brak dostępu' using errcode = '42501';
  end if;
  -- Zablokowany wpis zostaje (bez user_id), żeby po usunięciu konta nie dało się założyć go od nowa.
  update etl.member set user_id = null where user_id = uid and status = 'blocked';
  delete from etl.member where user_id = uid;
  delete from auth.users where id = uid;
  return true;
end $$;
revoke execute on function public.web_member_delete_me() from public;
grant execute on function public.web_member_delete_me() to authenticated, service_role;

-- Panel właściciela (klucz właściciela): lista kont, zaproszenia, blokada, usunięcie, tryb rejestracji.
create or replace function public.web_owner_members(k text) returns json
language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  if not etl.owner_key_ok(k) then
    raise exception 'brak dostępu' using errcode = '42501';
  end if;
  return json_build_object(
    'mode', coalesce((select value from etl.app_setting where key = 'signup_mode'), 'invite'),
    'items', coalesce((select json_agg(json_build_object(
        'email', m.email, 'status', m.status, 'invited_at', m.invited_at, 'joined_at', m.joined_at,
        'last_seen', m.last_seen, 'note', m.note,
        'provider', (select string_agg(distinct i.provider, ', ') from auth.identities i where i.user_id = m.user_id))
      order by m.invited_at desc) from etl.member m), '[]'::json));
end $$;
revoke execute on function public.web_owner_members(text) from public;
grant execute on function public.web_owner_members(text) to anon, authenticated, service_role;

create or replace function public.web_owner_member_set(k text, addr text, action text, note text default null)
returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
declare
  e text := lower(trim(coalesce(addr, '')));
  u uuid;
begin
  if not etl.owner_key_ok(k) then
    raise exception 'brak dostępu' using errcode = '42501';
  end if;
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(e) > 254 then
    raise exception 'nieprawidłowy adres' using errcode = '22023';
  end if;
  if action = 'invite' then
    select id into u from auth.users where lower(email) = e and email_confirmed_at is not null limit 1;
    insert into etl.member (email, user_id, status, joined_at, note)
      values (e, u, case when u is null then 'invited' else 'active' end,
              case when u is null then null else now() end, left(note, 200))
      on conflict (email) do update
        set status = case when etl.member.user_id is not null then 'active' else 'invited' end,
            note = coalesce(left(excluded.note, 200), etl.member.note);
  elsif action = 'block' then
    update etl.member set status = 'blocked' where email = e;
  elsif action = 'remove' then
    select user_id into u from etl.member where email = e;
    delete from etl.member where email = e;
    if u is not null then delete from auth.users where id = u; end if;
  else
    raise exception 'nieznana operacja' using errcode = '22023';
  end if;
  return true;
end $$;
revoke execute on function public.web_owner_member_set(text, text, text, text) from public;
grant execute on function public.web_owner_member_set(text, text, text, text) to anon, authenticated, service_role;

create or replace function public.web_owner_signup_mode(k text, mode text) returns text
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if not etl.owner_key_ok(k) then
    raise exception 'brak dostępu' using errcode = '42501';
  end if;
  if mode not in ('invite', 'open') then
    raise exception 'nieznany tryb' using errcode = '22023';
  end if;
  update etl.app_setting set value = mode, updated_at = now() where key = 'signup_mode';
  return mode;
end $$;
revoke execute on function public.web_owner_signup_mode(text, text) from public;
grant execute on function public.web_owner_signup_mode(text, text) to anon, authenticated, service_role;
