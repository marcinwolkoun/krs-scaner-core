-- =====================================================================
-- KRS Scaner :: 0700 :: wskaźniki finansowe + agregaty branżowe PKD
-- Obie tabele liczy worker (pakiet `finance`), nie frontend, żeby
-- rankingi i kwartyle były spójne i szybkie. formula_version pozwala
-- przeliczyć historię po zmianie definicji wskaźnika.
-- =====================================================================

create table public.financial_ratio (
  statement_id       uuid primary key references public.financial_statement(id) on delete cascade,
  entity_id          uuid not null references public.entity(id) on delete cascade,
  fiscal_year        smallint not null,
  -- rentowność (ułamki, 0.123 = 12,3%)
  ros                numeric(12,6),   -- zysk netto / przychody
  operating_margin   numeric(12,6),   -- EBIT / przychody
  ebitda_margin      numeric(12,6),   -- EBITDA / przychody
  roa                numeric(12,6),   -- zysk netto / średnie aktywa (lub koniec okresu, gdy brak roku poprzedniego)
  roe                numeric(12,6),   -- zysk netto / średni kapitał własny; null gdy kapitał <= 0
  -- płynność
  current_ratio      numeric(12,4),   -- aktywa obrotowe / zobowiązania krótkoterminowe
  quick_ratio        numeric(12,4),   -- (aktywa obrotowe - zapasy) / zobowiązania krótkoterminowe
  cash_ratio         numeric(12,4),
  -- zadłużenie
  debt_ratio         numeric(12,6),   -- zobowiązania i rezerwy / aktywa
  equity_ratio       numeric(12,6),
  net_debt_to_ebitda numeric(12,4),   -- null gdy EBITDA <= 0
  interest_coverage  numeric(12,4),
  -- dynamika r/r
  revenue_growth     numeric(12,6),
  net_profit_growth  numeric(12,6),
  ebitda_growth      numeric(12,6),
  uses_average_base  boolean not null default false,
  formula_version    smallint not null default 1,
  computed_at        timestamptz not null default now()
);
create index ratio_entity_year on public.financial_ratio (entity_id, fiscal_year desc);

-- Agregaty branżowe. region = 'PL' (cały kraj) albo kod TERYT województwa;
-- size_class = 'all' albo klasa wielkości wg przychodów.
create table public.pkd_aggregate (
  pkd_id             integer not null references public.pkd_code(id),
  fiscal_year        smallint not null,
  region             varchar(2) not null default 'PL',
  size_class         text not null default 'all'
                       check (size_class in ('all','micro','small','medium','large')),
  entities_active    integer not null,              -- aktywne podmioty z kodem (na koniec roku)
  entities_reporting integer not null,              -- z obowiązującym sprawozdaniem za rok
  revenue_sum        numeric(24,2),
  net_profit_sum     numeric(24,2),
  ebitda_sum         numeric(24,2),
  total_assets_sum   numeric(24,2),
  revenue_yoy        numeric(12,6),                 -- dynamika łącznych przychodów r/r (cała populacja)
  revenue_yoy_lfl    numeric(12,6),                 -- like-for-like: tylko podmioty raportujące w obu latach
  revenue_cagr_3y    numeric(12,6),
  revenue_cagr_5y    numeric(12,6),
  net_margin_q1      numeric(12,6),
  net_margin_q2      numeric(12,6),                 -- mediana
  net_margin_q3      numeric(12,6),
  ebitda_margin_q1   numeric(12,6),
  ebitda_margin_q2   numeric(12,6),
  ebitda_margin_q3   numeric(12,6),
  roe_q2             numeric(12,6),
  revenue_q2         numeric(20,2),
  computed_at        timestamptz not null default now(),
  primary key (pkd_id, fiscal_year, region, size_class)
);
create index pkd_aggregate_year on public.pkd_aggregate (fiscal_year, pkd_id) where region = 'PL' and size_class = 'all';

-- Klasa wielkości wg przychodów (progi w PLN; do kalibracji).
create or replace function public.size_class_of(revenue numeric)
returns text language sql immutable parallel safe as $$
  select case
    when revenue is null          then null
    when revenue <    10000000    then 'micro'   -- < ok. 2 mln EUR
    when revenue <    50000000    then 'small'   -- < ok. 10 mln EUR
    when revenue <   215000000    then 'medium'  -- < ok. 50 mln EUR
    else 'large' end
$$;
