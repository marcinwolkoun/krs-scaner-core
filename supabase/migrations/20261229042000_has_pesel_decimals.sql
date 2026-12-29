-- Fałszywy alarm z 29.12: mediana wieku spółek z 11 cyframi po kropce (np. 12.34567890123) wyglądała jak PESEL.
-- Pomijamy tylko rozwinięcie dziesiętne: cyfra i kropka przed liczbą, a zaraz po niej koniec, przecinek lub nawias.
create or replace function etl.has_pesel(t text) returns boolean
language sql immutable parallel safe strict set search_path to 'public' as $$
  select t ~ '\d{11}' and exists (
    select 1 from regexp_matches(t, '(?<![0-9A-Za-z-])(?:(?<![0-9]\.)(\d{11})(?![0-9A-Za-z-])|(\d{11})(?![0-9A-Za-z,}\])-]|$))', 'g') m
    where etl.is_pesel(coalesce(m[1], m[2])))
$$;
