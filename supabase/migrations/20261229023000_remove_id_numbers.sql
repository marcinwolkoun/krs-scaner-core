-- Numery PESEL przepisane w nazwach funkcji z archiwum MSiG: usuwamy same numery, reszta opisu zostaje.
-- Decyzja właściciela z 28.12.2026. Nowe zapisy: zdarzenia pilnuje msig_event_safe_title, dowody wyzwalacz poniżej.
create or replace function etl.safe_evidence_trigger()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$ begin
  new.detail := jsonb_set(new.detail, '{functionTitle}', to_jsonb(etl.strip_id_numbers(new.detail->>'functionTitle')));
  return new;
end $$;
revoke all on function etl.safe_evidence_trigger() from public;
create or replace trigger person_evidence_safe_title before insert or update of detail on public.person_evidence
  for each row when (new.detail->>'functionTitle' ~ '\d(?:[ -]?\d){10,}') execute function etl.safe_evidence_trigger();

do $$
declare n int;
begin
  -- Wyzwalacz zdarzeń zastąpiłby cały opis; tu zmieniamy tylko numer. Wyłączenie i włączenie w jednej transakcji.
  alter table etl.msig_person_event disable trigger msig_event_safe_title;
  update etl.msig_person_event set function_title = regexp_replace(function_title, '\d{11,}', '[numer]', 'g') where function_title ~ '\d{11}';
  get diagnostics n = row_count;
  raise notice 'zdarzenia: %', n;
  alter table etl.msig_person_event enable trigger msig_event_safe_title;
  update public.person_evidence set detail = jsonb_set(detail, '{functionTitle}', to_jsonb(regexp_replace(detail->>'functionTitle', '\d{11,}', '[numer]', 'g')))
    where detail->>'functionTitle' ~ '\d{11}';
  get diagnostics n = row_count;
  raise notice 'dowody: %', n;
end $$;
