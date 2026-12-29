-- Sygnał „brak zarządu”: czynna spółka kapitałowa albo spółdzielnia, w której odpis nie wymienia nikogo w zarządzie.
do $$
declare
  d text := pg_get_functiondef('public.web_registry_signals(text[])'::regprocedure);
begin
  if position('noboard' in d) > 0 then return; end if;
  if position('select distinct on (e.id) e.id,' in d) = 0 or position('''bad'', coalesce((' in d) = 0 then raise exception 'web_registry_signals: inna treść niż oczekiwana'; end if;
  d := replace(d, 'select distinct on (e.id) e.id,', 'select distinct on (e.id) e.id, e.status, e.legal_form, e.last_synced_at,');
  d := replace(d, '''bad'', coalesce((', '''noboard'', me.status = ''active'' and me.last_synced_at is not null and me.legal_form in (''sp_zoo'', ''sa'', ''psa'', ''cooperative'')
      and not exists (select 1 from relationship r where r.target_entity_id = me.id and r.valid_to is null and r.role in (''board_president'', ''board_member'', ''liquidator'')),
    ''bad'', coalesce((');
  execute d;
end $$;
