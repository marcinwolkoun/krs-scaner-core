-- Test kont na zaproszenie (etl.member, bramka na auth.users, etl.is_member). Cały w transakcji, nic nie zostaje.
begin;
do $t$
declare uid uuid := gen_random_uuid(); u2 uuid := gen_random_uuid(); r json; k text := 'k' || repeat('x', 30);
begin
  -- 1. bez zaproszenia konto nie powstaje
  begin
    insert into auth.users(id, email) values (gen_random_uuid(), 'obcy@example.com');
    raise exception 'FAIL obcy wpuszczony';
  exception when sqlstate 'P0001' then
    if sqlerrm like 'FAIL%' then raise; end if;
  end;
  -- 2. zaproszenie przez panel właściciela, wielkość liter bez znaczenia
  perform public.web_owner_member_set(k, ' Zaproszony@Example.com ', 'invite', 'test');
  insert into auth.users(id, email) values (uid, 'Zaproszony@example.com');
  perform set_config('request.jwt.claims', json_build_object('sub', uid)::text, true);
  if etl.is_member() then raise exception 'FAIL dostęp przed potwierdzeniem e-maila'; end if;
  update auth.users set email_confirmed_at = now() where id = uid;
  if not etl.is_member() then raise exception 'FAIL brak dostępu po potwierdzeniu'; end if;
  -- 3. blokada
  perform public.web_owner_member_set(k, 'zaproszony@example.com', 'block');
  if etl.is_member() then raise exception 'FAIL zablokowany ma dostęp'; end if;
  perform public.web_owner_member_set(k, 'zaproszony@example.com', 'invite');
  if not etl.is_member() then raise exception 'FAIL ponowne zaproszenie nie przywraca'; end if;
  -- 4. bez klucza właściciela panel nie działa
  begin
    perform public.web_owner_members('zly-klucz-zly-klucz-zly-klucz');
    raise exception 'FAIL panel bez klucza';
  exception when sqlstate '42501' then null;
  end;
  r := public.web_owner_members(k);
  if json_array_length(r->'items') <> 1 or r->>'mode' <> 'invite' then raise exception 'FAIL lista %', r; end if;
  -- 5. tryb otwarty
  perform public.web_owner_signup_mode(k, 'open');
  insert into auth.users(id, email, email_confirmed_at) values (u2, 'nowy@example.com', now());
  perform set_config('request.jwt.claims', json_build_object('sub', u2)::text, true);
  if not etl.is_member() then raise exception 'FAIL tryb otwarty'; end if;
  perform public.web_owner_signup_mode(k, 'invite');
  -- 5b. zablokowany po usunięciu konta nie zakłada go od nowa (także w trybie otwartym)
  perform public.web_owner_signup_mode(k, 'open');
  perform public.web_owner_member_set(k, 'zaproszony@example.com', 'block');
  perform set_config('request.jwt.claims', json_build_object('sub', uid)::text, true);
  perform public.web_member_delete_me();
  if not exists (select 1 from etl.member where email = 'zaproszony@example.com' and status = 'blocked' and user_id is null) then
    raise exception 'FAIL wpis zablokowany zniknął';
  end if;
  begin
    insert into auth.users(id, email) values (gen_random_uuid(), 'zaproszony@example.com');
    raise exception 'FAIL zablokowany założył konto ponownie';
  exception when sqlstate 'P0001' then
    if sqlerrm like 'FAIL%' then raise; end if;
  end;
  perform public.web_owner_signup_mode(k, 'invite');
  perform set_config('request.jwt.claims', json_build_object('sub', u2)::text, true);
  -- 6. rola authenticated: status i usunięcie własnego konta; brak dostępu do tabeli i funkcji właściciela bez klucza
  set local role authenticated;
  r := public.web_member_status();
  if not (r->>'member')::boolean then raise exception 'FAIL status %', r; end if;
  begin
    perform count(*) from etl.member;
    raise exception 'FAIL authenticated czyta etl.member';
  exception when insufficient_privilege then null;
  end;
  perform public.web_member_delete_me();
  reset role;
  if exists (select 1 from auth.users where id = u2) or exists (select 1 from etl.member where email = 'nowy@example.com') then
    raise exception 'FAIL konto nie usunięte';
  end if;
  -- 7. anon nie ma stanu konta
  set local role anon;
  begin
    perform public.web_member_status();
    raise exception 'FAIL anon woła web_member_status';
  exception when insufficient_privilege then null;
  end;
  reset role;
  raise notice 'member_accounts: OK';
end $t$;
rollback;
