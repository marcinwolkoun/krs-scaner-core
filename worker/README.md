# Worker ETL – KRS Scaner

Node.js 22 + TypeScript. Pobiera dane z rejestrów, parsuje sprawozdania i zapisuje je do Postgresa (Supabase).

## Co jest gotowe (etap 3)

| Moduł | Ścieżka | Stan |
|---|---|---|
| Parser e-sprawozdań (XML MF) | `src/fs-parser/parse.ts` | JednostkaInna / Mała / Skonsolidowana, w złotych i w tysiącach, RZiS porównawczy i kalkulacyjny, RPP pośredni i bezpośredni, podpis XAdES (enveloped i enveloping z base64) |
| Ujednolicenie do `fs_summary` | `src/fs-parser/summarize.ts` | przychody, EBIT, EBITDA (z metodą), zysk netto, bilans, dług finansowy, przepływy, capex |
| Wskaźniki | `src/finance/ratios.ts` | ROS, marże, ROA/ROE na średnich saldach, płynność, zadłużenie, dług netto/EBITDA, dynamika r/r |
| Polityki konektorów | `src/connectors/core/with-policies.ts` | cache (Redis lub pamięć), rate limit na sekundę i dzienny, retry z backoffem, circuit breaker, serve-stale-on-error, tryby `mock / live / record / replay` |
| Konektor KRS | `src/connectors/krs/` | odpis aktualny → podmiot, PKD, zarząd, RN, prokurenci, wspólnicy z % udziałów, likwidatorzy. **Sprawdzony na żywym API** (PKP SA, Allegro, Google Poland). Osoby fizyczne w API są zanonimizowane: zapisywane per spółka, bez scalania |
| Konektor Biała Lista VAT | `src/connectors/vat-whitelist/` | status VAT, rachunki, `requestId` MF. **Sprawdzony na żywym API** |
| Osoby z innych źródeł | `src/persons/` | podpisy XAdES ze sprawozdań (kwalifikowany, profil zaufany), odpisy KRS w PDF pobrane ręcznie (`pdftotext`), dopasowanie do masek API KRS, aliasy, `person_evidence`; widoczność i usuwanie danych osobowych w migracji `person_privacy` |
| Monitor Sądowy i Gospodarczy | `src/connectors/msig/`, `src/persons/msig*.ts` | archiwum numerów MS, parser działu XV (wpisy KRS do 11.2025), zdarzenia osób z HMAC PESEL, ujawnianie osób z API KRS; PDF w `MSIG_CACHE_DIR` (zawierają PESEL: przechowywać prywatnie) |
| Masowe zasilanie KRS | `src/pipeline/krs-sync.ts` | biuletyn zmian, MSiG, spółki-matki → kolejka → odpisy; słownik PKD z odpisów |
| GUS REGON | `src/connectors/regon/bir.ts` | BIR1.1: kontakt, TERYT, PKD z GUS (wymaga klucza) |
| Codzienny przebieg | `src/cli/daily.ts` | cały ETL jednym poleceniem, kroki w `etl.run` |
| Mapy strony (SEO) | `src/seo/` | `v_sitemap_entry` → indeks + pliki po 50 tys. adresów → bucket Storage `seo` (lub katalog lokalny) |
| Loadery | `src/loaders/` | idempotentny upsert podmiotu, różnicowa synchronizacja powiązań (zamykanie krawędzi datą), deduplikacja osób, korekty sprawozdań, flagi ryzyka VAT |
| Seed mock | `src/seed/generate.ts` → `supabase/seed.sql` | 24 spółki z 3 branż + 3 holdingi, 38 osób, 141 powiązań, 94 sprawozdania 2022–2025, KRZ, VAT, flagi ryzyka, agregaty PKD |

## Uruchomienie

```bash
npm install
npm test                          # testy jednostkowe (bez bazy)
DATABASE_URL=postgres://... npm test   # + testy integracyjne loaderów
npm run seed:generate             # odtwarza supabase/seed.sql
npm run fs:parse -- plik.xml      # parsuje e-sprawozdanie i wypisuje wskaźniki
CONNECTOR_KRS_MODE=live npm run krs:fetch -- 0000012345 --load
CONNECTOR_VAT_WHITELIST_MODE=live npm run vat:check -- 5252674798 --load
npm run persons:signers -- sprawozdanie.xml --load 0000012345   # wymaga PERSON_ID_PEPPER
npm run persons:krs-pdf -- Odpis_Aktualny_KRS_0000012345.pdf --load   # wymaga pdftotext i PERSON_ID_PEPPER
npm run msig -- sync 2025 --max 5 && npm run msig -- reveal   # wymaga pdftotext i PERSON_ID_PEPPER
npm run krs:sync -- discover --days 30 && npm run krs:sync -- process --limit 5000
BIR_API_KEY=... npm run regon -- --all --limit 500
npm run daily                     # codzienny przebieg (cron)
npm run seo:sitemaps              # wymaga SITE_URL, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (albo --out katalog)
```

Za proxy HTTP (np. kontener chmurowy) Node 22 potrzebuje `NODE_USE_ENV_PROXY=1`; to nie dotyczy produkcji.

Lokalnie bez Supabase CLI: Postgres 16 + `supabase/tests/00_supabase_stub.sql`, potem migracje i `supabase/seed.sql`.

## Do zrobienia przed produkcją

1. Decyzja o źródle danych osób fizycznych (API KRS je anonimizuje), bez tego graf osób łączy tylko spółki.
2. Sprawdzić parser na kilkudziesięciu prawdziwych plikach z RDF, zwłaszcza **JednostkaMikro** (inna struktura RZiS) i nowszych wersjach schematów (`1-3`, `2-0`).
3. Odpis pełny KRS → `krs_entry` / `krs_change` (historia zmian), konektory BIR1.1, CRBR, KRZ, RDF oraz kolejki BullMQ z harmonogramem.

## Codzienny przebieg w GitHub Actions

`.github/workflows/daily.yml` uruchamia `npm run daily` codziennie o 03:15 UTC (oraz ręcznie: Actions → „Codzienny cykl ETL” → Run workflow). Hasła nie trzeba: workflow pobiera token OIDC GitHuba, a funkcja Supabase `etl-credentials` po jego weryfikacji (to repozytorium, gałąź main, ten workflow) ustawia roli `etl_worker` hasło ważne 2 godziny. Sekret `DATABASE_URL`, jeśli ustawiony, ma pierwszeństwo. Wyłączenie dostępu: `alter role etl_worker nologin;`. Opcjonalnie `PERSON_ID_PEPPER`. Przebieg pobiera do 2500 odpisów KRS (ok. 30–45 min) i nie zapisuje treści odpisów w bazie (`RAW_DOCUMENT_PAYLOAD=none`), żeby zmieścić się w planie Free. Wyniki kroków: `select * from etl.run order by id desc`.
