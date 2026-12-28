-- Kilkanaście spółek ma nowy numer KRS i dawną datę rejestracji (ponowny wpis). Ich starszych sprawozdań
-- nie ma pod nowym numerem, więc nie twierdzimy, że czegoś brakuje.
do $$
declare d text; o text; c text := 'not (me.krs >= ''0001000000'' and me.registered_at < ''2022-10-01'')';
begin
  select pg_get_functiondef('public.web_registry_signals'::regproc) into o;
  if position('me.registered_at' in o) > 0 then return; end if;
  d := replace(o, 'e.fs_count, e.krs,', 'e.fs_count, e.registered_at, e.krs,');
  d := replace(d, 'me.fs_count is not null,', 'me.fs_count is not null and ' || c || ',');
  d := replace(d, 'w.fs_due < current_date - 30)', 'w.fs_due < current_date - 30 and ' || c || ')');
  if position('e.registered_at' in d) = 0 or (length(d) - length(replace(d, c, ''))) <> 2 * length(c) then raise exception 'web_registry_signals ma inną treść niż oczekiwana'; end if;
  execute d;
end $$;
