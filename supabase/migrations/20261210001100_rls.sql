-- =====================================================================
-- KRS Scaner :: 1100 :: Row Level Security i uprawnienia
-- Frontend (Lovable, supabase-js z kluczem publishable) widzi tylko
-- dane publiczne i własne dane użytkownika. Zapisy danych rejestrowych
-- robi wyłącznie worker ETL (service_role omija RLS).
-- =====================================================================

-- schemat etl niedostępny dla klientów
revoke all on schema etl from anon, authenticated;

-- dane publiczne: odczyt dla wszystkich, brak zapisu
do $$
declare t text;
begin
  foreach t in array array[
    'pkd_code','pkd_mapping','pkd_closure','entity','entity_name_history','entity_pkd',
    'relationship','entity_representation','krs_entry','krs_change',
    'vat_check','bank_account','insolvency_proceeding','risk_flag',
    'fs_position','fs_xsd_mapping','financial_statement','fs_line_item','fs_summary',
    'financial_ratio','pkd_aggregate','sector_multiple','entity_event','person','person_merge']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to anon, authenticated using (true)', t || '_read', t);
    execute format('revoke insert, update, delete, truncate on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- osoby: bez kolumn technicznych do deduplikacji (RODO)
revoke select on public.person from anon, authenticated;
grant select (id, first_name, second_names, last_name, full_name_norm, citizenship, residence_country)
  on public.person to anon, authenticated;
revoke select on public.person_merge from anon, authenticated;

-- dane użytkownika: tylko właściciel
alter table public.valuation         enable row level security;
alter table public.peer_group        enable row level security;
alter table public.peer_group_member enable row level security;
alter table public.watchlist_item    enable row level security;
alter table public.alert_delivery    enable row level security;

create policy valuation_owner on public.valuation for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy peer_group_owner on public.peer_group for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy peer_group_member_owner on public.peer_group_member for all to authenticated
  using (exists (select 1 from public.peer_group g where g.id = peer_group_id and g.user_id = (select auth.uid())))
  with check (exists (select 1 from public.peer_group g where g.id = peer_group_id and g.user_id = (select auth.uid())));
create policy watchlist_owner on public.watchlist_item for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy alert_delivery_owner on public.alert_delivery for select to authenticated
  using (user_id = (select auth.uid()));
create policy alert_delivery_seen on public.alert_delivery for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- funkcje obliczeniowe tylko dla workera
revoke execute on function public.compute_pkd_aggregates(smallint) from public, anon, authenticated;
revoke execute on function public.refresh_pkd_closure() from public, anon, authenticated;
