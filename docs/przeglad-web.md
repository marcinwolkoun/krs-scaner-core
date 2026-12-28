# Przegląd wydajności web_* pod limit 5 sekund

28.12.2026 · zadanie 4 · punkt odniesienia 942deac · dla Claude

**Najpierw zmierzyć web_query z dwiema filtracjami i web_segments z czterema grupami.** Dwa poniższe indeksy są kandydatami do próby na kopii. Nie ma migracji ani zmiany w bazie. Nie mierzyłem Supabase. Wynik lokalny pokazuje zachowanie fragmentów zapytań, nie gwarantuje czasu pełnego RPC.

## Co sprawdziłem

| Funkcja | Ustalenie z migracji | Pierwsza próba |
| --- | --- | --- |
| web_query, web_facets_calc, web_text_hits | web_full_registry_speed i filter_lists przewidują gotowe liczniki dla pojedynczych prostych filtrów. Przy zestawie województwo i sekcja trzeba również wyliczyć rozkłady. common_words obsługuje tylko pierwszą stronę prostego zapytania przy zgodnym limicie i świeżym zapisie. | Rozdzielić koszty pobrania identyfikatorów, liczników i web_company_rows. Porównać samo PKD, region z PKD oraz drugą stronę popularnego słowa. Sprawdzić również off 9950. |
| web_list | Osobne grupowanie według sekcji i odczyt pierwszych rekordów. Indeks sortowania przyspieszy najwyżej część pracy. | Porównać stolicę województwa z małą miejscowością oraz samo województwo. Zweryfikować warunki capital > 0 i active_only. |
| web_segments, web_filter | web_query_compare materializuje zbiór i oblicza percentyle oraz wiele agregatów do czterech razy. segment_filing dodaje liczniki terminowości. | Porównać 1 i 4 segmenty. Przy zapisie na dysk ograniczyć projekcję do używanych kolumn przed materializacją i przetestować percentyle w jednym wywołaniu tablicowym. Przyspieszenie samego LIMIT tu nie zadziała. |
| web_recent_changes | entry_changes odróżnia filtr klucza JSON od rodzaju wpisu. krs_entry_recent_idx i krs_entry_changes_idx obsługują daty, drugi tylko wiersze z różnicami. | Sprawdzić kind=rdf, kind=court oraz co=board osobno. Przy co funkcja pomija gałąź kind. Zmierzyć pierwszą i setną stronę. |
| web_watch_changes, web_last_entries | Odpowiednio do 30 i 200 numerów. Pierwsze zapytanie ma globalny limit 100 wpisów, drugie wybiera ostatni wpis na spółkę przez LATERAL. | Sprawdzić istniejące indeksy po entity_id i liczbę wierszy na pętlę. Zachować ::bpchar. 100 wpisów nie gwarantuje pokrycia wszystkich 30 spółek. |
| web_company_position, web_meta_base, web_sitemap_companies_xml | Są już rozkłady, podział metadanych i granice części map zamiast głębokiego OFFSET. | Porównać 1 i 8 podmiotów, rozmiar metadanych, pierwszą i ostatnią część mapy. Nie kopiować pełnej tabeli na Worker. |

Nie powielać web_entity_fs_due z last_statement, web_entity_proceeding z io_savings ani indeksów adresowych z address_indexes. Przed zmianą porównać definicje, nie tylko nazwy.

## Próba A/B

[Skrypt lokalny](web-proba.sql) tworzy dwie tabele tymczasowe w transakcji i kończy ją ROLLBACK. Uruchomiono w PGlite 0.6.4, PostgreSQL 19 WASM. 750 000 sztucznych wierszy podmiotów z równomiernym podziałem na 16 województw i 21 sekcji, 1 500 000 wpisów z 5% sygnatur typu RDF. Bez prawdziwych danych, złączeń i budowy JSON. Jeden przebieg A przed B. Pamięć podręczna i model rozkładu ograniczają porównywalność czasów.

| Fragment | A | B |
| --- | --- | --- |
| Województwo i sekcja, pierwsze 50 według kapitału | BitmapAnd, 2232 bloki sterty, 8,65 ms | Index Scan i Incremental Sort, 54 pobrane wiersze wejściowe, 0,29 ms |
| Wpisy RDF, 51 po pominięciu 4950 | Indeks ogólny odrzucił 95 038 wierszy, 14,23 ms | Indeks częściowy bez odrzucania przez ten filtr, 1,90 ms |

W szczególności sprawdzić powtarzalne kwoty kapitału, null i silnie nierówne województwa. Duża grupa remisów może znacznie zwiększyć koszt sortowania. Próba B nie pokrywa wielowartościowego wyboru sekcji ani prefixu primary_code.

## Kandydaci, wyłącznie do oddzielnych prób po pomiarze

```sql
-- A. Gdy para woj + section z sortowaniem kapitału jest częsta.
CREATE INDEX CONCURRENTLY web_entity_woj_section_cap_trial
ON etl.web_entity (woj, section, capital DESC NULLS LAST);

-- B. Gdy istotną część czasu zajmuje odrzucanie wpisów innych niż RDF.
CREATE INDEX CONCURRENTLY krs_entry_rdf_recent_trial
ON public.krs_entry (entry_date DESC, id DESC)
WHERE entry_no > 1 AND case_signature LIKE 'RDF/%';
```

Wykonuje tylko Claude, na kopii, pojedynczo poza blokiem transakcji. Sprawdzić zapas dysku, wersję PostgreSQL, brak odpowiedników i stan indisvalid. Jeśli etl.web_entity jest wymieniana przy pełnym odświeżaniu, uwzględnić odtworzenie i koszt indeksu w ETL. Wycofanie tylko indeksu utworzonego w danej próbie przez DROP INDEX CONCURRENTLY ze schematem. Nie usuwać dotychczasowych indeksów.

## Procedura odbioru

1. Na kopii z właściwymi statystykami i rozkładem sprawdzić pg_indexes oraz definicje funkcji po wszystkich poprawkach przez pg_get_functiondef. Nie eksportować treści rekordów ani zapytań użytkowników.
2. Przykładowy pomiar dla roli o uprawnieniach aplikacji. Każdy przypadek uruchamiać we własnej transakcji. Po przekroczeniu czasu wykonać ROLLBACK.

```sql
BEGIN READ ONLY;
SET LOCAL statement_timeout = '5s';
EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)
SELECT public.web_query('{"woj":"małopolskie","pkd":"I","ord":"capital","off":0,"lim":50}'::jsonb);
ROLLBACK;
```

3. Porównać wariant bez indeksu i z jednym indeksem, kolejność prób zmieniać. Oddzielić pierwsze wykonanie i co najmniej 30 powtórzeń rozgrzanych. EXPLAIN otoczki PL/pgSQL nie pokazuje wnętrza dynamicznego SQL. Dla operatora odtworzyć sam SELECT z tymi samymi warunkami i zbadać osobno. Zanotować p50, p95, maksimum, timeouty, bufory, pliki tymczasowe, rozmiar indeksu oraz czas odświeżania.
4. Próg proponowany do akceptacji to p95 poniżej 4 s, zero przekroczeń 5 s i identyczne identyfikatory, kolejność, liczniki i braki przed oraz po. Jeśli ograniczeniem są agregaty lub regresja ETL przewyższa zysk, zrezygnować z indeksu. Po wyborze osobna migracja z kolejnym znacznikiem i planem odwrotu.
