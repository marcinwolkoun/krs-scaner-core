-- =====================================================================
-- KRS Scaner :: 0600 :: sprawozdania finansowe (RDF / e-sprawozdania)
--
-- Dwie warstwy:
--  1) fs_line_item  – pełny, "długi" zapis każdej pozycji z XML
--                     zmapowanej na kanoniczny plan pozycji (fs_position),
--                     niezależnie od schematu XSD (Inna / Mała / Mikro).
--  2) fs_summary    – "szeroki", typowany wiersz na sprawozdanie z ~30
--                     kluczowymi wielkościami. Z niego liczą się wskaźniki,
--                     wykresy, rankingi i agregaty PKD.
-- =====================================================================

-- Kanoniczny plan pozycji (np. 'BS.A.II.1', 'PL.CMP.A', 'CF.IND.A.II.1').
create table public.fs_position (
  id                 integer generated always as identity primary key,
  code               text not null unique,
  statement          public.fs_statement not null,
  pl_variant         public.pl_variant,            -- tylko dla RZiS
  parent_id          integer references public.fs_position(id),
  ordinal            integer not null,              -- kolejność wyświetlania
  name_pl            text not null,
  is_total           boolean not null default false
);

-- Mapowanie elementów XSD (różne wersje schematów MF) na pozycje kanoniczne.
create table public.fs_xsd_mapping (
  id                 integer generated always as identity primary key,
  schema_code        text not null,                -- np. 'JednostkaInnaWZlotych', 'JednostkaMalaWZlotych'
  schema_version     text not null,                -- np. '1-2', '1-3'
  xml_path           text not null,                -- np. 'Bilans/Aktywa/Aktywa_A/Aktywa_A_II'
  position_id        integer not null references public.fs_position(id),
  sign               smallint not null default 1 check (sign in (-1, 1)),
  unique (schema_code, schema_version, xml_path)
);

create table public.financial_statement (
  id                 uuid primary key default gen_random_uuid(),
  entity_id          uuid not null references public.entity(id) on delete cascade,
  period_start       date not null,
  period_end         date not null,
  fiscal_year        smallint generated always as (extract(year from period_end)::smallint) stored,
  schema_family      public.fs_schema_family not null,
  schema_code        text not null,
  schema_version     text,
  pl_variant         public.pl_variant,
  cf_method          public.cf_method,             -- null: brak RPP (np. jednostki mikro/małe)
  currency           char(3) not null default 'PLN',
  amounts_unit       integer not null default 1 check (amounts_unit in (1, 1000)), -- w złotych / w tysiącach
  is_consolidated    boolean not null default false,
  is_correction      boolean not null default false,
  supersedes_id      uuid references public.financial_statement(id),
  is_effective       boolean not null default true, -- false po zastąpieniu korektą
  going_concern      boolean,                       -- założenie kontynuacji działalności
  approved_at        date,                          -- data zatwierdzenia
  filed_at           date,                          -- data złożenia do RDF
  auditor_opinion    text,
  rdf_document_id    text,                          -- id dokumentu w RDF
  raw_document_id    uuid,                          -- -> etl.raw_document
  parse_status       public.parse_status not null default 'pending',
  parse_warnings     jsonb not null default '[]'::jsonb,
  source             public.data_source not null default 'rdf',
  created_at         timestamptz not null default now(),
  constraint fs_period check (period_end > period_start)
);
-- dokładnie jedno obowiązujące sprawozdanie jednostkowe/skonsolidowane na okres
create unique index fs_effective_uq on public.financial_statement (entity_id, period_end, is_consolidated) where is_effective;
create index fs_entity_year on public.financial_statement (entity_id, fiscal_year desc);

create table public.fs_line_item (
  statement_id       uuid not null references public.financial_statement(id) on delete cascade,
  position_id        integer not null references public.fs_position(id),
  value_current      numeric(20,2),                 -- rok bieżący, zawsze w PLN (po przeliczeniu amounts_unit)
  value_prior        numeric(20,2),                 -- rok poprzedni (porównywalne dane z tego samego XML)
  primary key (statement_id, position_id)
);
create index fs_line_item_pos on public.fs_line_item (position_id);

-- Ujednolicone wielkości finansowe (wszystko w PLN).
create table public.fs_summary (
  statement_id       uuid primary key references public.financial_statement(id) on delete cascade,
  entity_id          uuid not null references public.entity(id) on delete cascade,
  fiscal_year        smallint not null,
  months             smallint not null default 12,  -- długość okresu (rok obrotowy ≠ kalendarzowy, pierwszy rok)
  is_consolidated    boolean not null default false,
  -- RZiS
  revenue            numeric(20,2),                 -- przychody netto ze sprzedaży (produkty + towary i materiały)
  operating_costs    numeric(20,2),
  depreciation       numeric(20,2),                 -- amortyzacja (RZiS porównawczy lub RPP)
  operating_profit   numeric(20,2),                 -- EBIT ≈ zysk z działalności operacyjnej
  ebitda             numeric(20,2),
  ebitda_method      public.ebitda_method not null default 'not_available',
  financial_income   numeric(20,2),
  financial_costs    numeric(20,2),
  interest_costs     numeric(20,2),
  gross_profit       numeric(20,2),                 -- zysk brutto
  income_tax         numeric(20,2),
  net_profit         numeric(20,2),
  -- Bilans
  total_assets       numeric(20,2),
  fixed_assets       numeric(20,2),
  current_assets     numeric(20,2),
  inventories        numeric(20,2),
  st_receivables     numeric(20,2),
  cash               numeric(20,2),                 -- środki pieniężne i inne aktywa pieniężne
  equity             numeric(20,2),
  share_capital      numeric(20,2),
  provisions         numeric(20,2),
  lt_liabilities     numeric(20,2),
  st_liabilities     numeric(20,2),
  total_liabilities  numeric(20,2),                 -- zobowiązania i rezerwy na zobowiązania (bez kapitału)
  financial_debt     numeric(20,2),                 -- kredyty, pożyczki, dłużne papiery, inne zob. finansowe (dł.+kr.)
  net_debt           numeric(20,2) generated always as (financial_debt - coalesce(cash, 0)) stored,
  -- RPP
  cfo                numeric(20,2),
  cfi                numeric(20,2),
  cff                numeric(20,2),
  capex              numeric(20,2),
  -- inne
  employees_avg      numeric(10,1),
  computed_at        timestamptz not null default now()
);
create index fs_summary_entity_year on public.fs_summary (entity_id, fiscal_year desc);
create index fs_summary_year_rev    on public.fs_summary (fiscal_year, revenue desc nulls last) where not is_consolidated;
