-- Kanał RSS obserwowanych: do 200 spółek na liście (wcześniej 30); nadal najwyżej 100 najnowszych wpisów.
do $$
declare o text;
begin
  select pg_get_functiondef('public.web_watch_changes'::regproc) into o;
  if position('krs[1:200]' in o) > 0 then return; end if;
  if position('krs[1:30]' in o) = 0 then raise exception 'web_watch_changes ma inną treść niż oczekiwana'; end if;
  execute replace(o, 'krs[1:30]', 'krs[1:200]');
end $$;
