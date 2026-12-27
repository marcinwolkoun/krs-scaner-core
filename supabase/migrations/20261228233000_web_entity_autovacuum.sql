-- Po każdym odświeżeniu wyszukiwarki przybywa ok. 10% wierszy, a domyślny próg autovacuum to 20%. Bez niego skan samego
-- indeksu czyta tabelę z dysku (27.12: 72 tys. zbędnych odczytów na 222 tys. wierszy). Wycofanie: alter table … reset (…).
alter table etl.web_entity set (autovacuum_vacuum_scale_factor = 0.02, autovacuum_vacuum_insert_scale_factor = 0.02, autovacuum_analyze_scale_factor = 0.02);
alter table public.entity set (autovacuum_vacuum_scale_factor = 0.05, autovacuum_vacuum_insert_scale_factor = 0.05);
