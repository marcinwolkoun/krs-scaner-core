-- Dane wspólne strony bez listy powiązań (grupy liczy baza: 20261226001000). Zostają słowniki, liczniki i ostatnie wpisy,
-- więc web_meta_core oddaje gotowy JSON bez przetwarzania i nie rośnie razem z liczbą spółek.
-- Wycofanie: web_meta_build z 20261222000100, web_meta_core z 20261226000300.
do $do$
declare
  d text := pg_get_functiondef('public.web_meta_build()'::regprocedure);
  a int := position('  ''links'', (select coalesce(json_agg' in d);
  b int := position('  ''multiples'',' in d);
begin
  if a > 0 and b > a then
    execute left(d, a - 1) || substr(d, b);
  elsif a > 0 then
    raise exception 'web_meta_build: nie znaleziono końca listy powiązań';
  end if;
end $do$;

create or replace function public.web_meta_core()
returns json
language sql stable security definer
set search_path to 'public'
as $function$
  select public.web_meta();
$function$;
