-- Podział web_meta (~2,8 MB): zwykłe strony pobierają tylko część wspólną (~0,7 MB),
-- a powiązania spółka–spółka (linked, links; ~2,1 MB) tylko strony grup kapitałowych.
-- web_meta() zostaje bez zmian. Wycofanie: strona wraca do web_meta().
create or replace function public.web_meta_core()
 returns json language sql stable security definer set search_path to 'public'
as $function$
  select ((public.web_meta()::jsonb) - 'linked' - 'links')::json;
$function$;

create or replace function public.web_meta_groups()
 returns json language sql stable security definer set search_path to 'public'
as $function$
  select json_build_object('linked', m->'linked', 'links', m->'links') from (select public.web_meta()::jsonb as m) x;
$function$;

revoke all on function public.web_meta_core() from public, authenticated;
revoke all on function public.web_meta_groups() from public, authenticated;
grant execute on function public.web_meta_core() to anon, service_role;
grant execute on function public.web_meta_groups() to anon, service_role;
