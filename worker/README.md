# Worker ETL – KRS Scaner

Node.js 22 + TypeScript. Pobiera dane z rejestrów, parsuje sprawozdania i zapisuje je do Postgresa (Supabase).

## Co jest gotowe (etap 3)

| Moduł | Ścieżka | Stan |
|---|---|---|
| Parser e-sprawozdań (XML MF) | `src/fs-parser/parse.ts` | JednostkaInna / Mała / Skonsolidowana, w złotych i w tysiącach, RZiS porównawczy i kalkulacyjny, RPP pośredni i bezpośredni, podpis XAdES (enveloped i enveloping z base64) |
| Ujednolicenie do `fs_summary` | `src/fs-parser/summarize.ts` | przychody, EBIT, EBITDA (z metodą), zysk netto, bilans, dług finansowy, przepływy, capex |
| Wskaźniki | `src/finance/ratios.ts` | ROS, marże, ROA/ROE na średnich saldach, płynność, zadłużenie, dług netto/EBITDA, dynamika r/r |
| Polityki konektorów | `src/connectors/core/with-policies.ts` | cache (Redis lub pamięć), rate limit na sekundę i dzienny, retry z backoffem, circuit breaker, serve-stale-on-error, tryby `mock / live / record / replay` |
| Konektor KRS | `src/connectors/krs/` | odpis aktualny → podmiot, PKD, zarząd, RN, prokurenci, wspólnicy z % udziałów, likwidatorzy |
| Konektor Biała Lista VAT | `src/connectors/vat-whitelist/` | status VAT, rachunki, `requestId` MF |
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
```

Lokalnie bez Supabase CLI: Postgres 16 + `supabase/tests/00_supabase_stub.sql`, potem migracje i `supabase/seed.sql`.

## Do zrobienia przed produkcją

1. **Nagrać prawdziwe odpowiedzi API KRS i Białej Listy** (`CONNECTOR_*_MODE=record`) i dopasować mapery. Mapery są napisane według znanego kształtu odpowiedzi, ale ta sesja nie miała dostępu sieciowego do tych hostów, więc nie były sprawdzone na żywych danych.
2. Sprawdzić parser na kilkudziesięciu prawdziwych plikach z RDF, zwłaszcza **JednostkaMikro** (inna struktura RZiS) i nowszych wersjach schematów (`1-3`, `2-0`).
3. Odpis pełny KRS → `krs_entry` / `krs_change` (historia zmian), konektory BIR1.1, CRBR, KRZ, RDF oraz kolejki BullMQ z harmonogramem.
