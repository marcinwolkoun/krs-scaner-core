# krs-scaner-core (szkic, etap 1–2)

- `docs/ARCHITEKTURA.md` – decyzje, architektura, model danych, konektory ETL, założenia UI.
- `supabase/migrations/` – schemat bazy (11 migracji, Supabase/Postgres 15+).
- `supabase/tests/` – zaślepki Supabase i test dymny dla lokalnego Postgresa (bez Supabase CLI).
- `worker/src/connectors/core/` – kontrakt konektorów (TypeScript, szkic do implementacji w etapie 3).

Zastosowanie w projekcie Supabase: `supabase link --project-ref <ref> && supabase db push`.
