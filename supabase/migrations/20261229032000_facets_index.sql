-- =====================================================================
-- KRS Scaner :: 1229-0320 :: Liczniki filtrów z samego indeksu
-- /szukaj z kilkoma filtrami liczyło podziały z całej tabeli etl.web_entity (ok. 6,8 tys. bloków z dysku,
-- 1,5 s, a podczas ładowania danych ponad 5 s i błąd 500). Indeks zawiera wszystkie kolumny, których
-- potrzebuje web_facets_calc, i najczęstsze filtry, więc tabela nie jest wtedy czytana.
-- =====================================================================
set lock_timeout = '3s';
set statement_timeout = '55s';

create index if not exists web_entity_facets on etl.web_entity (woj, status, section, primary_code)
  include (legal_form, capital, registered_at, city, gmina);
