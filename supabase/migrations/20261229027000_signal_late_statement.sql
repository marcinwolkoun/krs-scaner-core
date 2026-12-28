-- Lista kontrahentów: termin pierwszego brakującego sprawozdania, gdy minął ponad 30 dni temu
-- (tyle tolerancji co filtr „sprawozdania”: sąd wpisuje wzmiankę z opóźnieniem). null = brak zaległości albo nie wiadomo ('fsknown').
do $$
declare d text; o text;
begin
  select pg_get_functiondef('public.web_registry_signals'::regproc) into o;
  if position('fslate' in o) > 0 then return; end if;
  d := replace(o, '    ''noboard'',', '    ''fsknown'', me.fs_count is not null,
    ''fslate'', (select w.fs_due from etl.web_entity w where w.id = me.id and w.fs_due < current_date - 30),
    ''noboard'',');
  d := replace(d, 'e.last_synced_at, e.krs,', 'e.last_synced_at, e.fs_count, e.krs,');
  if position('fslate' in d) = 0 or position('e.fs_count' in d) = 0 then raise exception 'web_registry_signals ma inną treść niż oczekiwana'; end if;
  execute d;
end $$;
