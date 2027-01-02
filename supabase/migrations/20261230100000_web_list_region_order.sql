-- Strona regionu (/region/<woj>[/<miasto>]) woła web_list z ord = 'revenue'. Bez indeksu w tej kolejności
-- baza czytała z dysku wszystkie spółki województwa (mazowieckie: 180 tys. wierszy), żeby wybrać 60 pierwszych.
-- Przy zimnym buforze to ponad 3 s, limit roli anon, więc strona dawała 500 (30.12.2026).
-- Te indeksy dają gotową kolejność: zapytanie czyta tylko tyle wierszy, ile pokazuje strona.
create index if not exists web_entity_woj_revenue
  on etl.web_entity (woj, revenue desc nulls last, ltrim(name_norm)) include (id);
create index if not exists web_entity_woj_city_revenue
  on etl.web_entity (woj, city, revenue desc nulls last, ltrim(name_norm)) include (id);
