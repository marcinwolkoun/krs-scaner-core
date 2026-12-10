-- =====================================================================
-- KRS Scaner :: 0100 :: rozszerzenia, schematy, typy wyliczeniowe
-- Zgodne z Supabase (Postgres 15+). Tabele aplikacyjne w `public`
-- (czytane przez frontend Lovable przez supabase-js + RLS),
-- dane surowe i operacyjne ETL w `etl` (niewystawione przez PostgREST).
-- =====================================================================

-- Supabase trzyma rozszerzenia w schemacie `extensions`.
create schema if not exists extensions;
create extension if not exists pg_trgm  with schema extensions;
create extension if not exists unaccent with schema extensions;

create schema if not exists etl;

-- Niezmienna (IMMUTABLE) normalizacja tekstu do wyszukiwania i indeksów trigramowych.
create or replace function public.normalize_text(txt text)
returns text
language sql immutable parallel safe strict
as $$
  select lower(regexp_replace(
           extensions.unaccent('extensions.unaccent'::regdictionary, txt),
           '[^[:alnum:] ]+', ' ', 'g'))
$$;

-- ---------- typy ----------
create type public.registry_type as enum (
  'krs_p',        -- KRS, rejestr przedsiębiorców
  'krs_s',        -- KRS, rejestr stowarzyszeń / fundacji
  'foreign',      -- podmiot zagraniczny (np. udziałowiec)
  'none'          -- brak wpisu (np. podmiot tylko z REGON)
);

create type public.legal_form as enum (
  'sp_zoo','sa','psa','sp_j','sp_k','ska','sp_p','cooperative',
  'foundation','association','state_enterprise','foreign_branch',
  'foreign_company','other'
);

create type public.entity_status as enum (
  'active','in_liquidation','in_bankruptcy','in_restructuring',
  'suspended','deregistered'
);

create type public.data_source as enum (
  'krs','rdf','regon','crbr','vat_whitelist','krz','manual','mock'
);

-- Role na krawędziach grafu powiązań
create type public.relation_role as enum (
  'board_member',        -- członek zarządu
  'board_president',     -- prezes zarządu
  'supervisory_board',   -- rada nadzorcza
  'audit_committee',     -- komisja rewizyjna
  'proxy',               -- prokurent
  'shareholder',         -- wspólnik / akcjonariusz (dział 1 KRS)
  'general_partner',     -- komplementariusz
  'limited_partner',     -- komandytariusz
  'liquidator',          -- likwidator
  'receiver',            -- syndyk / zarządca (KRZ)
  'founder',             -- fundator / założyciel
  'beneficial_owner'     -- beneficjent rzeczywisty (CRBR)
);

create type public.pkd_version as enum ('2007','2025');
create type public.pkd_level   as enum ('section','division','group','class','subclass');

create type public.fs_schema_family as enum (
  'jednostka_inna','jednostka_mala','jednostka_mikro','jednostka_op',
  'bank','insurance','investment_fund','consolidated','other'
);
create type public.pl_variant     as enum ('comparative','calculation'); -- RZiS porównawczy / kalkulacyjny
create type public.fs_statement   as enum ('BS','PL','CF','EQ','TAX');    -- bilans, RZiS, RPP, ZZwK, podatek
create type public.cf_method      as enum ('indirect','direct');
create type public.parse_status   as enum ('pending','parsed','partial','failed');
create type public.ebitda_method  as enum ('pl_depreciation','cf_depreciation','not_available');

create type public.vat_status      as enum ('active','exempt','not_registered');
create type public.insolvency_type as enum (
  'bankruptcy',                  -- upadłość
  'arrangement_approval',        -- postępowanie o zatwierdzenie układu
  'accelerated_arrangement',     -- przyspieszone postępowanie układowe
  'arrangement',                 -- postępowanie układowe
  'remedial',                    -- postępowanie sanacyjne
  'other'
);
create type public.risk_flag_type as enum (
  'krz_bankruptcy','krz_restructuring','vat_not_registered','vat_exempt',
  'in_liquidation','deregistered','missing_financials','negative_equity',
  'going_concern_doubt','bank_account_mismatch','board_vacancy'
);
create type public.severity     as enum ('info','low','medium','high','critical');
create type public.size_class   as enum ('micro','small','medium','large');
create type public.valuation_method as enum ('multiples','dcf');
create type public.multiple_source  as enum ('gpw_peers','damodaran','manual','internal_transactions');
