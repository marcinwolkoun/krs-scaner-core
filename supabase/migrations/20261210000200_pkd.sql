-- =====================================================================
-- KRS Scaner :: 0200 :: słownik PKD (2007 i 2025) + mapowanie
-- PKD 2025 obowiązuje od 1.01.2025; spółki mają czas na aktualizację
-- kodów w KRS do 31.12.2026. Dane finansowe 2021-2025 są opisane
-- kodami PKD 2007, więc trzymamy obie wersje i tabelę przejść.
-- =====================================================================

create table public.pkd_code (
  id          integer generated always as identity primary key,
  version     public.pkd_version not null,
  code        varchar(10) not null,              -- np. '62.01.Z', '62', 'J'
  level       public.pkd_level not null,
  section     char(1) not null,                  -- sekcja (litera)
  parent_id   integer references public.pkd_code(id),
  name        text not null,
  slug        text generated always as ((case version when '2007' then '2007' else '2025' end) || '-' || lower(replace(code, '.', '-'))) stored,
  unique (version, code)
);
create index pkd_code_parent_idx on public.pkd_code(parent_id);
create index pkd_code_name_trgm  on public.pkd_code using gin (public.normalize_text(name) extensions.gin_trgm_ops);

-- Tabela przejść GUS PKD 2007 -> PKD 2025 (relacje 1:1, 1:n, n:1).
create table public.pkd_mapping (
  from_id     integer not null references public.pkd_code(id),
  to_id       integer not null references public.pkd_code(id),
  is_default  boolean not null default false,    -- domyślny cel przy automatycznej reklasyfikacji
  note        text,
  primary key (from_id, to_id)
);

comment on table public.pkd_mapping is
  'Klucz przejścia PKD 2007 -> 2025 (GUS). Pozwala liczyć agregaty branżowe w jednej wersji klasyfikacji dla całego szeregu czasowego.';
