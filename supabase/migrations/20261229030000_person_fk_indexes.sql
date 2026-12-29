-- Dopasowywanie nazwisk wspólników scala rekordy osób. Bez tych indeksów każde usunięcie
-- scalonego rekordu przeglądało całe trzy tabele, które na osobę wskazują.
set lock_timeout = '3s';
create index if not exists msig_event_person on etl.msig_person_event (person_id) where person_id is not null;
create index if not exists person_alias_person on etl.person_alias (person_id);
create index if not exists person_merge_into on public.person_merge (into_id);
