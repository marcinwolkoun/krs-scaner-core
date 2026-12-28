-- Test list zapisanych na koncie (etl.member.watch). Cały w transakcji, nic nie zostaje.
begin;
do $t$
declare a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); r json;
begin
  insert into etl.member(email) values ('a@example.com'), ('b@example.com');
  insert into auth.users(id, email, email_confirmed_at) values (a, 'a@example.com', now()), (b, 'b@example.com', now());
  perform set_config('request.jwt.claims', json_build_object('sub', a)::text, true);
  set local role authenticated;
  perform public.web_member_watch_set('{"main":["0000000001"],"folders":[],"filters":[]}');
  r := public.web_member_watch();
  if r->'data'->'main'->>0 <> '0000000001' or r->>'at' is null then raise exception 'FAIL zapis %', r; end if;
  begin
    perform public.web_member_watch_set('{"notes":{}}');
    raise exception 'FAIL notatki przyjęte';
  exception when sqlstate '22023' then null;
  end;
  -- drugie konto widzi tylko swoje listy
  perform set_config('request.jwt.claims', json_build_object('sub', b)::text, true);
  r := public.web_member_watch();
  if r->>'data' is not null then raise exception 'FAIL cudze listy'; end if;
  -- czyszczenie
  perform set_config('request.jwt.claims', json_build_object('sub', a)::text, true);
  perform public.web_member_watch_set(null);
  if public.web_member_watch()->>'at' is not null then raise exception 'FAIL czyszczenie'; end if;
  perform public.web_member_watch_set('{"main":[]}');
  reset role;
  -- wpis zablokowany po usunięciu konta nie trzyma list
  update etl.member set status = 'blocked' where user_id = a;
  begin
    perform public.web_member_watch();
    raise exception 'FAIL zablokowany czyta';
  exception when sqlstate '42501' then null;
  end;
  perform public.web_member_delete_me();
  if (select watch is not null or user_id is not null from etl.member where email = 'a@example.com') then raise exception 'FAIL listy zostały'; end if;
  if has_function_privilege('anon', 'public.web_member_watch()', 'execute') or has_function_privilege('anon', 'public.web_member_watch_set(jsonb)', 'execute') then
    raise exception 'FAIL anon ma prawo';
  end if;
  raise notice 'OK';
end $t$;
rollback;
