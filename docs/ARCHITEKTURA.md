# KRS Scaner – schemat bazy i architektura

Stan: 10.12.2026. Wariant wybrany przez Marcina: **Lovable (frontend) + Supabase (baza, Auth, API) + osobny worker ETL w Node.js**.

Etapy 1–2 (schemat bazy, struktura projektu, konektory ETL) zaakceptowane 10.12.2026. Etap 3 (worker: parser XML, konektory KRS i Biała Lista sprawdzone na żywych API, seed mock, mapy strony) opisany w `worker/README.md`.

Aktualizacja 10.12.2026: frontend to **Lovable na TanStack Start z SSR** (nie React + Vite SPA), na własnej domenie, bo ruch z Google jest ważny (sekcja 6a).

---

## 1. Decyzje do akceptacji

| # | Decyzja | Rekomendacja | Dlaczego |
|---|---------|--------------|----------|
| 1 | Sposób opisu schematu | **Migracje SQL Supabase jako źródło prawdy** (`supabase/migrations`), worker generuje typy Drizzle przez `drizzle-kit pull` | Lovable i Supabase CLI pracują na migracjach SQL. Schemat korzysta z rzeczy, których Prisma nie wyrazi, a Drizzle tylko częściowo: RLS, granty kolumnowe, częściowe indeksy unikalne, kolumny generowane, funkcje RPC z rekurencyjnym CTE, `GROUPING SETS`. Prisma odpada (słabe wsparcie RLS/widoków/CTE, ciężki runtime). Drizzle zostaje jako typowany klient w workerze. |
| 2 | Backend ETL | **Node.js 22 + TypeScript** (worker, bez NestJS) zamiast FastAPI | Jeden język z frontendem, te same typy (`supabase gen types`). Parsowanie XML sprawozdań nie wymaga Pythona: wystarczy strumieniowy `saxes`/`fast-xml-parser` + walidacja XSD w testach. API dla frontendu daje Supabase (PostgREST + RPC), więc osobny serwer HTTP jest zbędny. |
| 3 | Kolejki i cache | **Redis + BullMQ** (np. Upstash lub Redis na Railway/Fly) | Zgodne ze specyfikacją; dojrzałe limity per kolejka, retry, harmonogramy. Alternatywa bez Redisa: Supabase Queues (pgmq) + cache w Postgres (mniej usług, słabszy rate limiting). |
| 4 | Wykresy | **Apache ECharts** zamiast Recharts | Natywne boxploty (kwartyle Q1–Q3 w PKD Explorer), `dataZoom`, wykresy wodospadowe (most EBITDA→zysk netto), heatmapa tabeli wrażliwości DCF, renderer canvas dla dużych serii. Recharts nie ma boxplotu ani heatmapy. |
| 5 | Graf powiązań | **Cytoscape.js** (`react-cytoscapejs` + layout `fcose`) zamiast React Flow | To biblioteka do analizy sieci: układy siłowe, setki–tysiące węzłów, filtrowanie i rozwijanie sąsiedztwa. React Flow jest do edytorów diagramów (ręczne pozycjonowanie, brak dobrych układów sieciowych). Funkcja `graph_neighborhood` zwraca JSON gotowy dla Cytoscape. |
| 6 | Wersja PKD w analityce | **PKD 2007 jako oś szeregów czasowych, PKD 2025 równolegle** z tabelą przejść | Termin aktualizacji kodów w KRS mija 31.12.2026, a sprawozdania 2022–2025 są opisane PKD 2007. Schemat trzyma obie wersje (`pkd_code.version`) i mapowanie, więc przełączenie widoku na PKD 2025 nie wymaga migracji. |
| 7 | Gdzie stoi Supabase | **Własny projekt Supabase podłączony do Lovable** (nie Lovable Cloud) | Worker ETL i migracje muszą mieć pełny dostęp (service role, połączenie Postgres, Supabase CLI). |
| 8 | Repozytoria | **Dwa repo**: `krs-scaner-web` (synchronizowane z Lovable) i `krs-scaner-core` (migracje, worker, fixtures) | Lovable synchronizuje z GitHub całe repo z aplikacją w katalogu głównym; monorepo by mu przeszkadzało. Typy bazy generowane do obu repo z tych samych migracji. |

---

## 2. Architektura

```mermaid
flowchart LR
  subgraph Zrodla[Oficjalne źródła]
    KRS[API KRS]; RDF[RDF / e-KRS]; BIR[GUS BIR1.1]; CRBR[CRBR]; WL[Biała Lista VAT]; KRZ[KRZ]
  end
  subgraph Worker[krs-scaner-core: worker Node.js]
    SCH[Harmonogram BullMQ] --> Q[(Redis: kolejki, rate limit, cache)]
    Q --> CON[Konektory<br/>fetch + map]
    CON --> PARSE[Parser XML sprawozdań<br/>XSD → pozycje kanoniczne]
    CON --> LOAD[Loadery: idempotentny upsert]
    PARSE --> LOAD
    LOAD --> MET[Wskaźniki, flagi ryzyka, zdarzenia]
  end
  subgraph Supabase
    PG[(Postgres: public + etl)]; ST[(Storage: surowe XML/JSON)]; AUTH[Auth]; REST[PostgREST + RPC]
  end
  subgraph Lovable[krs-scaner-web: Lovable, TanStack Start SSR]
    UI[Karta spółki · Graf · PKD Explorer · Porównania · Wycena]
  end
  Zrodla --> CON
  LOAD --> PG
  CON --> ST
  MET --> PG
  UI -->|supabase-js, klucz publishable, RLS| REST --> PG
  UI --> AUTH
```

Zasady:
- **Frontend tylko czyta** dane rejestrowe (RLS: `select` dla wszystkich, brak zapisu). Zapisuje wyłącznie własne dane użytkownika (wyceny, peer groups, obserwowane).
- **Worker jest jedynym pisarzem** danych rejestrowych (rola `service_role` / bezpośrednie połączenie Postgres).
- **Ciężkie obliczenia w bazie lub workerze**, lekkie w przeglądarce: agregaty PKD i rankingi liczy Postgres, wskaźniki liczy worker, a kalkulator DCF/mnożników działa po stronie klienta (suwaki bez opóźnień), z zapisem scenariusza do tabeli `valuation`.

---

## 3. Struktura folderów

```
krs-scaner-core/                      # repo: baza + ETL
├─ supabase/
│  ├─ config.toml
│  ├─ migrations/                     # ← dostarczone w tym etapie (11 plików)
│  └─ seed/                           # etap 3: PKD 2007/2025, plan pozycji fs_position, mapowania XSD, 20+ spółek mock
├─ worker/
│  ├─ src/
│  │  ├─ connectors/
│  │  │  ├─ core/                     # ← types.ts, canonical.ts (kontrakt, dostarczony)
│  │  │  │  ├─ http.ts                # undici + proxy, timeouty, User-Agent
│  │  │  │  ├─ rate-limiter.ts        # token bucket w Redis (współdzielony)
│  │  │  │  ├─ cache.ts               # Redis, serve-stale-on-error
│  │  │  │  ├─ retry.ts               # backoff + jitter + circuit breaker
│  │  │  │  └─ with-policies.ts       # dekorator: konektor → konektor z politykami i trybem mock
│  │  │  ├─ krs/      { client.ts, mapper.ts, diff.ts, fixtures/ }
│  │  │  ├─ rdf/      { client.ts, unwrap.ts (XAdES/ZIP), fixtures/ }
│  │  │  ├─ regon/    { soap-client.ts, mapper.ts, fixtures/ }
│  │  │  ├─ crbr/     { client.ts, mapper.ts, fixtures/ }
│  │  │  ├─ vat-whitelist/ { client.ts, mapper.ts, fixtures/ }
│  │  │  └─ krz/      { client.ts, mapper.ts, fixtures/ }
│  │  ├─ fs-parser/                   # parser sprawozdań
│  │  │  ├─ detect-schema.ts          # rozpoznanie XSD (Inna/Mała/Mikro, wersja, WZlotych/WTysiacach)
│  │  │  ├─ extract.ts                # strumieniowe czytanie pozycji (KwotaA / KwotaB)
│  │  │  ├─ map-positions.ts          # fs_xsd_mapping → fs_position
│  │  │  └─ summarize.ts              # fs_line_item → fs_summary (reguły poniżej)
│  │  ├─ identity/                    # dopasowanie podmiotów (KRS/NIP/REGON) i osób, HMAC PESEL
│  │  ├─ loaders/                     # upsert do public.*, zapis etl.raw_document
│  │  ├─ metrics/                     # wskaźniki, flagi ryzyka, entity_event
│  │  ├─ jobs/                        # definicje jobów BullMQ i harmonogram
│  │  ├─ db/                          # Drizzle (schema z drizzle-kit pull), klient
│  │  └─ main.ts
│  └─ test/                           # testy parsera na prawdziwych XML z RDF, testy mapperów na fixtures
├─ docs/ARCHITEKTURA.md               # ← ten dokument
├─ docker-compose.yml                 # Redis lokalnie (Supabase lokalnie: supabase start)
└─ .env.example                       # klucze i tryby konektorów (sekcja 5)

krs-scaner-web/                       # repo: Lovable (TanStack Start SSR + TS + Tailwind + shadcn/ui)
└─ src/
   ├─ routes/ (spolka/$krs/$slug, graf/$krs, pkd/$code/$slug, region/$woj/$miasto, porownaj, wycena/$krs, szukaj, sitemap[.]xml)
   ├─ features/ { company, graph, pkd, compare, valuation, watchlist }
   ├─ lib/finance/  { dcf.ts, multiples.ts, sensitivity.ts, format-pl.ts }   # silnik wyceny po stronie klienta
   ├─ lib/supabase/ { client.ts, types.gen.ts }
   └─ design/ { tokens.css, charts-theme.ts, cytoscape-style.ts }
```

---

## 4. Model danych

Pliki: `supabase/migrations/20261210000100…001100_*.sql`. Przetestowane na PostgreSQL 16 z zaślepkami Supabase (role `anon`/`authenticated`/`service_role`, `auth.uid()`): wszystkie migracje przechodzą, a test dymny potwierdził graf, wyszukiwarkę, ranking, agregaty PKD z kwartylami i dynamiką r/r oraz izolację RLS między użytkownikami.

```mermaid
erDiagram
  pkd_code ||--o{ pkd_code : parent
  pkd_code ||--o{ pkd_mapping : "2007→2025"
  entity ||--o{ entity_pkd : ma
  pkd_code ||--o{ entity_pkd : ""
  entity ||--o{ relationship : "target"
  person ||--o{ relationship : "holder (osoba)"
  entity ||--o{ relationship : "holder (spółka)"
  entity ||--o{ krs_entry : wpisy
  krs_entry ||--o{ krs_change : zmiany
  entity ||--o{ vat_check : ""
  entity ||--o{ insolvency_proceeding : KRZ
  entity ||--o{ risk_flag : ""
  entity ||--o{ financial_statement : ""
  financial_statement ||--o{ fs_line_item : pozycje
  fs_position ||--o{ fs_line_item : ""
  financial_statement ||--|| fs_summary : ""
  financial_statement ||--|| financial_ratio : ""
  pkd_code ||--o{ pkd_aggregate : "rok × region × wielkość"
  entity ||--o{ valuation : ""
  entity ||--o{ watchlist_item : ""
```

### Moduły schematu

| Obszar | Tabele | Kluczowe decyzje |
|---|---|---|
| Słownik PKD | `pkd_code`, `pkd_mapping`, `pkd_closure` | Pełna hierarchia (sekcja → podklasa) w obu wersjach. `pkd_closure` pozwala liczyć dział „62” z podklas „62.01.Z” jednym joinem. |
| Podmioty | `entity`, `entity_name_history`, `entity_pkd` | Jeden rekord na podmiot, klucze KRS/NIP/REGON unikalne i walidowane. Podmioty zagraniczne (udziałowcy) w tej samej tabeli (`country`, `foreign_reg_no`), żeby graf był jednorodny. Nazwy historyczne też są przeszukiwane. |
| Osoby | `person`, `person_merge` | **RODO**: PESEL nigdy jawnie, tylko HMAC z sekretem do deduplikacji. Kolumny techniczne niedostępne dla frontendu (granty kolumnowe). `identity_confidence` + `etl.review_queue` dla niepewnych dopasowań. |
| Powiązania | `relationship`, `entity_representation` | **Jedna tabela krawędzi** dla zarządu, RN, prokurentów, wspólników i beneficjentów CRBR. Posiadacz to osoba XOR spółka (constraint). `valid_from/valid_to` daje historię składu organów i udziałowców. |
| Historia KRS | `krs_entry`, `krs_change` | Wpisy z odpisu pełnego + diff na poziomie pól (dział, kategoria, stara/nowa wartość) dla osi czasu. |
| Zgodność i ryzyko | `vat_check`, `bank_account`, `insolvency_proceeding`, `risk_flag` | Historia sprawdzeń VAT z `mf_request_id` (dowód należytej staranności). Flagi ryzyka to wynik reguł, z datą podniesienia i zdjęcia. |
| Sprawozdania | `financial_statement`, `fs_position`, `fs_xsd_mapping`, `fs_line_item`, `fs_summary` | **Dwie warstwy**: pełne pozycje w kanonicznym planie (niezależnie od XSD) oraz typowany wiersz z ~30 wielkościami do wykresów i wskaźników. Korekty sprawozdań: `supersedes_id` + częściowy unikalny indeks „jedno obowiązujące na okres”. `amounts_unit` normalizuje „w tysiącach”. |
| Wskaźniki | `financial_ratio`, widok `v_entity_financials` | Liczone przez worker, z `formula_version`. ROA/ROE na średnich saldach, gdy jest rok poprzedni. Null tam, gdzie wskaźnik nie ma sensu (ROE przy ujemnym kapitale, dług netto/EBITDA przy EBITDA ≤ 0). |
| Agregaty PKD | `pkd_aggregate`, funkcja `compute_pkd_aggregates(rok)` | Na każdym poziomie PKD × (Polska / województwo / klasa wielkości) jednym `GROUPING SETS`. Mediana i kwartyle marży netto i EBITDA, suma przychodów, r/r całej populacji oraz **like-for-like** (tylko firmy raportujące w obu latach), CAGR 3 i 5 lat. |
| Wycena i porównania | `sector_multiple`, `valuation`, `peer_group(_member)` | Mnożniki sektorowe z datą i źródłem, domyślne dyskonto za brak płynności 25%. Scenariusze DCF/mnożnikowe zapisane jako jsonb z wersją silnika. Limit 5 spółek w grupie (trigger). |
| Monitoring | `watchlist_item`, `entity_event`, `alert_delivery` | Zdarzenia generowane przez worker z diffów KRS, flag i nowych sprawozdań. |
| ETL (schemat `etl`) | `raw_document`, `sync_state`, `run`, `review_queue` | Każda odpowiedź źródła zapisana raz (dedup po SHA-256), co pozwala przemapować historię bez ponownego pobierania. Niewidoczne dla frontendu. |

### Funkcje RPC dla frontendu

| Funkcja | Użycie |
|---|---|
| `search_all(q)` | Wyszukiwarka: NIP/KRS/REGON dokładnie, nazwa (także historyczna) trigramami bez polskich znaków, osoba z listą jej spółek. |
| `graph_neighborhood(root, max_depth, roles, min_ownership_pct, only_current, max_nodes)` | Graf: rekurencyjne CTE po `relationship`. 1. stopień w UI = `max_depth 2`, 2. stopień = `4`. Filtr „udziałowcy > 25%” = `min_ownership_pct => 25`. |
| `pkd_ranking(pkd, rok, województwo, min/max przychód, sortowanie)` | Ranking TOP w branży, działa na dowolnym poziomie PKD. |
| widok `v_entity_financials` | Tabele i wykresy finansowe, porównywarka. |
| tabela `pkd_aggregate` | Strony PKD (trendy, boxploty kwartyli). |

### Reguły ujednolicenia sprawozdań (`fs_summary`)

| Pole | RZiS porównawczy | RZiS kalkulacyjny | Uwagi |
|---|---|---|---|
| `revenue` | A.I + A.IV (sprzedaż produktów + towarów i materiałów) | A | Bez zmiany stanu produktów i kosztu wytworzenia na własne potrzeby, żeby oba warianty były porównywalne. |
| `depreciation` | B.I Amortyzacja | z RPP, metoda pośrednia A.II.1 | Brak obu źródeł → `ebitda_method = not_available`, EBITDA = null (dotyczy części jednostek małych i mikro). |
| `operating_profit` (EBIT) | F | I | Zysk z działalności operacyjnej. |
| `ebitda` | EBIT + amortyzacja | EBIT + amortyzacja | Metoda zapisana w `ebitda_method`. |
| `net_profit` | L | O | |
| `financial_debt` | Pasywa B.II.3 a–c + B.III.3 a–c (kredyty i pożyczki, dłużne papiery, inne zobowiązania finansowe) + odpowiedniki wobec jednostek powiązanych | jw. | Jednostki mikro nie mają tego podziału → `financial_debt` null, wskaźnik dług netto/EBITDA nie jest liczony. |
| `cash` | Aktywa B.III.1.c (środki pieniężne i inne aktywa pieniężne) | jw. | |
| `capex` | RPP B.II.1 (nabycie WNiP i rzeczowych aktywów trwałych) | jw. | |

Litery pozycji odnoszą się do załącznika nr 1 do ustawy o rachunkowości. Dokładne ścieżki XML per wersja XSD trafią do seeda `fs_xsd_mapping` w etapie 3 i będą sprawdzone na prawdziwych plikach z RDF.

---

## 5. Architektura konektorów ETL

### Kontrakt
Każdy konektor = `fetch` (I/O, zwraca surowe bajty) + `map` (czysta funkcja: surowe → kanoniczne DTO). Kod: `worker/src/connectors/core/types.ts`, `canonical.ts`. Wspólny dekorator `withPolicies` dokłada:
- **rate limiting**: token bucket w Redis, współdzielony przez wszystkie instancje workera, plus dzienne limity tam, gdzie źródło je ma;
- **cache**: Redis z TTL per źródło i `serve-stale-on-error`;
- **retry**: backoff wykładniczy z jitterem, circuit breaker po serii błędów;
- **tryby** `live | mock | record | replay` ustawiane w `.env` per źródło (`CONNECTOR_KRS_MODE=live`, `CONNECTOR_CRBR_MODE=mock`, …). Mock czyta fixtures z repo, `record` nagrywa prawdziwe odpowiedzi do fixtures, `replay` służy testom.

### Źródła (stan weryfikacji: 10.12.2026)

| Źródło | Dostęp | Klucz | MVP | Mapowanie | Odświeżanie |
|---|---|---|---|---|---|
| **API KRS** (`api-krs.ms.gov.pl`) | REST/JSON: odpis aktualny i pełny po numerze KRS, biuletyn zmian dziennych | nie | **live** | KRS → `entity`, `relationship`, `entity_pkd`, `krs_entry/krs_change` (diff odpisu pełnego) | biuletyn codziennie, odpis tylko dla zmienionych |
| **RDF / e-KRS** | Wyszukiwarka dokumentów finansowych MS; nie znalazłem oficjalnie udokumentowanego API | nie | **import plików + mock**, automatyzacja po sprawdzeniu regulaminu | KRS → `financial_statement` + pozycje. Pliki bywają podpisane (XAdES) lub spakowane, `unwrap.ts` je rozpakowuje | po terminie składania (lipiec) i co tydzień |
| **GUS BIR1.1** | SOAP: `Zaloguj`, `DaneSzukajPodmioty`, `DanePobierzPelnyRaport` | **tak** (bezpłatny, na wniosek; środowisko testowe z kluczem publicznym) | mock → live po otrzymaniu klucza | NIP/REGON → PKD, status, adres TERYT | miesięcznie |
| **CRBR** | Publiczna wyszukiwarka MF; brak potwierdzonego otwartego API | — | **mock** | NIP/KRS → `relationship` (role `beneficial_owner`) | miesięcznie |
| **Biała Lista VAT** (`wykazpodatnikowvat.mf.gov.pl`, dawniej wl-api.mf.gov.pl – wyłączony 1.12.2026) | REST/JSON wg NIP/REGON/rachunku | nie | **live** | NIP → `vat_check`, `bank_account` | wg limitów dziennych MF; przy większej skali plik płaski MF |
| **KRZ** | Publiczna wyszukiwarka MS; brak potwierdzonego API do pobierania masowego | — | **mock** | NIP/KRS → `insolvency_proceeding`, `risk_flag` | tygodniowo |

**Weryfikacja na żywo (10.12.2026)**: konektory KRS (`/api/krs/OdpisAktualny/{krs}?rejestr=P&format=json`) i Biała Lista (`/api/search/nip/{nip}?date=`) przetestowane na prawdziwych odpowiedziach, nagrane fixtures w `worker/test/fixtures/real/`. Znalezione i poprawione błędy: HTTP 400 przy polskich znakach w User-Agent, kształt identyfikatora wspólnika-spółki (`krs.krs`, `0000000000` = brak), REGON 14-cyfrowy, kapitał wpłacony, kwoty z kropkami tysięcy, `jedynyAkcjonariusz` bez gwarancji 100%.

**Ważne: API KRS anonimizuje osoby fizyczne** (np. `K*******`, PESEL `8**********`) w odpisie aktualnym i pełnym. Z tego źródła nie da się zbudować grafu osób łączącego spółki; pełne dane mają tylko osoby prawne (wspólnicy-spółki z numerem KRS). Worker zapisuje osoby zanonimizowane jako osobne rekordy w obrębie jednej spółki (`anonymized`, pewność 0) i nigdy ich nie scala między spółkami. Graf osobowy wymaga innego źródła (np. dokumenty e-KRS, CRBR dla beneficjentów) i decyzji prawnej (RODO). Graf spółka–spółka działa w pełni.

**Dane osób z innych źródeł (decyzja Marcina 10.12.2026: zbieramy wszystko, o publikacji zdecyduje opinia prawna; własny system, bez Rejestr.io)**:

| Źródło | Co daje | Automatyzacja |
|---|---|---|
| Podpisy XAdES pod e-sprawozdaniami | pełne imię i nazwisko członków zarządu, PESEL z certyfikatu kwalifikowanego / profilu zaufanego (tylko do HMAC) | tak, przy imporcie sprawozdań (`npm run persons:signers`) |
| Odpis PDF z wyszukiwarki KRS | pełne imiona i nazwiska zarządu, RN, prokurentów, wspólników i likwidatorów; PESEL obywateli polskich (tylko do HMAC); odpis pełny daje też historię | **nie**: PDF chroni token anty-automatyzacyjny (i Incapsula). Import ręcznie pobranych plików: `npm run persons:krs-pdf -- plik.pdf --load` (sprawdzone na prawdziwych odpisach: 9/9 osób Allegro scalonych z maskami API) |
| **Monitor Sądowy i Gospodarczy** (archiwum MS, wyszukiwarka-msig.ms.gov.pl) | wpisy KRS do ok. 29.11.2025 (Dz.U. 2025 poz. 1556): pełne imiona, nazwiska i PESEL wspólników, zarządu, RN, prokurentów, likwidatorów, z datą i numerem wpisu (powołania i wykreślenia) | **tak**: bezpłatne pliki PDF udostępnione do pobrania; `npm run msig -- sync <rok>` pobiera powoli (1 plik / 3 s), parsuje dział XV i zapisuje zdarzenia do `etl.msig_person_event` (PESEL tylko jako HMAC), `npm run msig -- reveal` dopasowuje do masek API KRS. Około 1500–2000 zdarzeń osób na numer, ok. 250 numerów rocznie |
| CRBR | beneficjenci rzeczywiści z PESEL | **nie**: CAPTCHA, brak API; tylko ręcznie |
| Rejestr.io API | pełne osoby i powiązania, 0,05 zł/zapytanie | technicznie tak, ale regulamin wymaga odrębnej zgody na publiczne katalogi i redystrybucję; bez umowy nie nadaje się dla publicznego portalu |

Zabezpieczeń źródeł nie obchodzimy. Wyszukiwarki KRS na PRS nie automatyzujemy także z powodu nowelizacji Dz.U. 2025 poz. 1556 (kary za nieuprawniony dostęp do usług sieciowych KRS). Zmiany po 29.11.2025 nie trafiają już do MSiG: dla nich zostają podpisy ze sprawozdań, odpisy PDF i wniosek o ponowne wykorzystywanie. Dopasowanie: `src/persons/reveal.ts` porównuje pełne dane z maską z API KRS w tej samej spółce (pierwsza litera, długość, pierwsza cyfra PESEL); jedno trafienie scala osobę i zapisuje alias w `etl.person_alias`, więc kolejna synchronizacja nie tworzy duplikatu. Każde źródło osoby trafia do `person_evidence`.

**Widoczność i usuwanie** (migracja `20261211000300_person_privacy.sql`): przełącznik `etl.app_setting.person_visibility` = `none | mock_only | all`, domyślnie `mock_only` (frontend widzi tylko fikcyjne osoby z seeda, do czasu opinii prawnej). RLS na `person` i `relationship` ukrywa osoby i ich krawędzie grafu. `etl.purge_person_data([osoba])` usuwa prawdziwe dane osób (całość albo jedną osobę, np. po sprzeciwie).

Endpoint biuletynu zmian KRS i PKD 2025 w raportach BIR do sprawdzenia przy kolejnych konektorach.

### Przepływ (BullMQ)

```mermaid
flowchart TD
  A[krs.bulletin: lista KRS zmienionych wczoraj] --> B[krs.fetch: odpis pełny]
  S[seed / ręczne dodanie] --> B
  B --> C[entity.upsert + diff → krs_change]
  C --> D[regon.fetch] & E[vat.check] & F[krz.check] & G[crbr.fetch] & H[rdf.list]
  H --> I[rdf.download] --> J[fs.parse → fs_line_item → fs_summary]
  J --> K[metrics.compute → financial_ratio]
  C & E & F & K --> L[risk.evaluate → risk_flag, entity_event]
  K --> M[pkd.aggregate: noc, compute_pkd_aggregates]
  L --> N[alerts.fanout → alert_delivery, e-mail]
```

Idempotencja: każdy job ma klucz (`źródło:typ:id:sha256`); jeśli surowa odpowiedź się nie zmieniła (`etl.sync_state.last_content_sha256`), dalsze kroki się nie uruchamiają.

Dane mockowe (etap 3): 20+ spółek z 3 kodów PKD (np. 62.01.Z, 56.10.A, 41.20.Z) za lata obrotowe 2022–2025, z powiązaniami osobowymi między nimi, żeby graf miał co pokazać.

---

## 5a. Zasilanie danymi i funkcje API (etap 4, 13.12.2026)

**Masowe zasilanie** (`npm run krs:sync`, kolejka `etl.krs_queue`): numery KRS z biuletynu zmian API KRS (`/api/krs/Biuletyn/{data}`, ok. 3 000 spółek w dzień roboczy), z archiwum MSiG i ze spółek-matek. Odpisy pobierane w tempie ok. 2/s (ok. 170 tys. dziennie przy pracy ciągłej). Odpowiedź 204 bez treści = brak odpisu w rejestrze. Słownik PKD 2007 uzupełnia się z oficjalnych nazw podklas w odpisach (poziomy wyżej z nazwą zastępczą do czasu importu słownika GUS).

**GUS REGON** (`npm run regon`, `src/connectors/regon/bir.ts`): BIR1.1 (SOAP 1.2), raporty `BIR11OsPrawna` i `BIR11OsPrawnaPkd`; uzupełnia www, e-mail, TERYT i PKD z GUS. Wymaga klucza GUS (bezpłatny, na wniosek) i dopuszczenia hosta `wyszukiwarkaregon.stat.gov.pl`.

**Codzienny przebieg** (`npm run daily`, cron): biuletyn z wczoraj → odpisy → ujawnianie osób z MSiG → Biała Lista VAT (limit dzienny) → domknięcie PKD i agregaty branżowe → mapy strony. Każdy krok w `etl.run`.

**Funkcje RPC dla stron** (migracja `20261213000200_api_functions.sql`, wszystkie `security invoker`, RLS obowiązuje):

| Funkcja | Strona |
|---|---|
| `company_profile(krs)` | karta spółki w jednym zapytaniu (dane, SEO, PKD, osoby i spółki-wspólnicy, udziały w innych spółkach, finanse, VAT, flagi ryzyka, upadłości, zdarzenia) |
| `person_profile(id)` | profil osoby: funkcje i udziały, aktualne i historyczne |
| `peer_comparison(entity, rok, n)` | porównanie z najbliższymi spółkami z tej samej podklasy PKD i kwartylami branży |
| `valuation_inputs(entity)` | dane do kalkulatora DCF i mnożników: ostatni rok, historia, CAGR, stawka podatku, mnożniki branżowe, domyślne założenia |
| `recent_changes(n, rodzaje, pkd)` | kanał zmian na stronę główną i do alertów |
| istniejące: `search_all`, `graph_neighborhood`, `pkd_ranking`, widoki `v_entity_financials`, `v_entity_seo`, `v_sitemap_entry` | wyszukiwarka, graf, ranking branży, SEO |

## 6. Frontend w Lovable: założenia UX i wyglądu

Cel: nowoczesny, profesjonalny produkt analityczny, który **nie wygląda jak typowa strona wygenerowana przez AI**. Brief dla Lovable (do wklejenia w etapie frontendu):

**Unikamy** (typowe cechy „AI slop”): fioletowo-niebieskich gradientów i świecących przycisków; glassmorphismu; hero z hasłem i trzema kartami funkcji; emoji jako ikon; wszystkiego w zaokrąglonych kartach z cieniem; ilustracji 3D i blobów; ogólnikowych tekstów marketingowych.

**Kierunek**: wydawniczo-terminalowy, jak dobre narzędzia finansowe (Bloomberg, FT, Linear):
- **Treść jest interfejsem**: strona główna to wyszukiwarka i dane (najwięksi gracze w branżach, świeże zmiany w KRS, nowe upadłości), nie landing.
- **Typografia**: jeden krój sans z cyframi tabelarycznymi (np. Geist lub IBM Plex Sans) + mono do identyfikatorów (KRS, NIP). Liczby wyrównane do prawej, polski format (`1 234,5 mln zł`, `12,3%`).
- **Kolor**: neutralna paleta „papier/atrament” i jeden akcent marki. Zmiany r/r w parze kolorów bezpiecznej dla daltonistów (niebieski/pomarańczowy), zawsze ze znakiem +/−, nie tylko kolorem.
- **Gęstość**: tabele z przyklejonym nagłówkiem i pierwszą kolumną, sparkline w wierszach, przełącznik gęstości. Linie i odstępy zamiast kart.
- **Nawigacja z klawiatury**: paleta poleceń ⌘K (wyszukiwanie spółek i osób), skróty na karcie spółki.
- **Stan w URL**: filtry, lata, wybrane spółki do porównania i parametry wyceny w adresie, żeby link dało się wysłać.
- **Responsywność i dostępność**: WCAG 2.2 AA, tryb ciemny, skeletony zamiast spinnerów, wykresy z tabelą danych jako alternatywą.
- **Wykresy**: wspólny motyw ECharts (bez domyślnej palety), adnotacje zamiast legend tam, gdzie się da.

---

## 6a. SEO (ruch z Google)

- **Renderowanie**: TanStack Start z SSR w Lovable (hosting Cloudflare Workers), własna domena na płatnym planie. Karty spółek, PKD i regionów renderowane po stronie serwera z danymi, `<title>`, opisem, canonical i JSON-LD (`Organization`).
- **Adresy**: `/spolka/{krs}/{slug}`, `/pkd/{kod}/{slug}`, `/region/{województwo}/{miasto}`. Slug liczy baza (`public.slugify`, kolumny `entity.slug`, `pkd_code.name_slug`), skrót formy prawnej zostaje w slugu (`kodwerk-sp-z-o-o`). Zły slug → 301 na kanoniczny.
- **Indeksowanie**: widok `v_entity_seo` (`indexable`, `lastmod`). Karta jest indeksowalna, gdy ma KRS, nie jest wykreślona i ma co najmniej jedno sprawozdanie; pozostałe dostają `noindex` (cienka treść).
- **Mapy strony**: worker (`npm run seo:sitemaps`) czyta `v_sitemap_entry`, dzieli na pliki po maks. 50 000 adresów, `lastmod` z dat zmian, i zapisuje do publicznego bucketu Storage `seo` (indeks `sitemap-index.xml` + `sitemap-{spolki|pkd|regiony}-N.xml`). Trasa `/sitemap.xml` we frontendzie zwraca indeks z bucketu; `robots.txt` wskazuje na nią. Klucz `service_role` tylko w workerze.

## 7. Ryzyka i otwarte kwestie

1. **RDF bez oficjalnego API**: automatyczne pobieranie sprawozdań wymaga sprawdzenia regulaminu i stabilności endpointów; do tego czasu import plików i mock.
2. **Tożsamość osób**: API KRS anonimizuje osoby fizyczne (sekcja 5), więc graf osób wymaga innego źródła. Nawet w dokumentach z pełnymi danymi odpisy KRS nie dają pełnego PESEL, więc ten sam człowiek może wystąpić jako kilka rekordów. Dopasowanie po imionach, nazwisku i fragmencie identyfikatora z oceną pewności; niepewne przypadki trafiają do kolejki weryfikacji.
3. **RODO**: portal publikuje dane osób z rejestrów jawnych, ale jako administrator danych musi spełnić obowiązek informacyjny i obsłużyć sprzeciw. Przed publicznym startem potrzebna jest opinia prawna.
4. **Lovable a migracje**: Lovable potrafi sam zmieniać schemat w Supabase. Ustalamy zasadę: zmiany schematu tylko przez migracje w `krs-scaner-core`, Lovable dostaje typy i funkcje RPC.
5. **Porównywalność branż**: zmiana PKD 2007 → 2025 w trakcie szeregu czasowego. Agregaty liczone wg kodu przeważającego na koniec roku; like-for-like ogranicza zniekształcenia.

---

## 8. Następny etap (po akceptacji)

1. Repozytoria na GitHub (`krs-scaner-core`, `krs-scaner-web`) i projekt Supabase.
2. Seed: słowniki PKD 2007/2025 z tabelą przejść GUS, plan pozycji `fs_position`, mapowania XSD, 20+ spółek mock.
3. Worker: konektory KRS i Biała Lista na żywo, parser XML sprawozdań z testami na prawdziwych plikach, wskaźniki, agregaty.
4. Frontend w Lovable wg sekcji 6.
