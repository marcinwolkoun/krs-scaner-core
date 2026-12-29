-- Rodzaj prokury i nazwa funkcji to w KRS wolny tekst: czasem zawierają imię, nazwisko, a nawet PESEL.
-- Zapisujemy więc rodzaj prokury ze stałej listy, a nazwę funkcji tylko wtedy, gdy nie wymienia osoby ani długiego numeru.
-- Wyzwalacze pilnują tego przy każdym zapisie, niezależnie od programu, który zapisuje. Starych wierszy nie zmieniają.
-- Ta sama lista rodzajów prokury: worker/src/connectors/krs/titles.ts.
create or replace function etl.safe_title(role text, title text)
returns text
language sql
stable
set search_path to 'public'
as $$
  select case
    when title is null then null
    when role = 'proxy' then
      case when title ~* 'oddziałow' then 'PROKURA ODDZIAŁOWA'
           when title ~* 'łączn' then case when title ~* 'zarząd' then 'PROKURA ŁĄCZNA Z CZŁONKIEM ZARZĄDU' else 'PROKURA ŁĄCZNA' end
           when title ~* 'samoistn|oddzieln|samodzieln|jednoosobow' then 'PROKURA SAMOISTNA'
           else 'PROKURA' end
    when title ~ '\d{6}' or title ~* 'pesel' or length(title) > 200 or etl.mentions_person(title) then null
    else title end;
$$;

create or replace function etl.strip_id_numbers(t text)
returns text
language sql
immutable
as $$ select regexp_replace(t, '\d(?:[ -]?\d){10,}', '[numer]', 'g') $$;

create or replace function etl.safe_title_trigger()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$ begin new.function_title := etl.safe_title(new.role::text, new.function_title); return new; end $$;

create or replace function etl.safe_rule_trigger()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$ begin new.representation_rule := etl.strip_id_numbers(new.representation_rule); return new; end $$;

revoke all on function etl.safe_title(text, text), etl.strip_id_numbers(text), etl.safe_title_trigger(), etl.safe_rule_trigger() from public;

create or replace trigger relationship_safe_title before insert or update of function_title on public.relationship
  for each row when (new.function_title is not null) execute function etl.safe_title_trigger();
create or replace trigger msig_event_safe_title before insert or update of function_title on etl.msig_person_event
  for each row when (new.function_title is not null) execute function etl.safe_title_trigger();
create or replace trigger representation_safe_rule before insert or update of representation_rule on public.entity_representation
  for each row when (new.representation_rule ~ '\d{6}|\d[ -]\d') execute function etl.safe_rule_trigger();
