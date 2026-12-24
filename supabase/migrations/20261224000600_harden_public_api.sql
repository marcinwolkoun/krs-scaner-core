-- Uszczelnienie publicznego API przed publikacją.
-- Strona czyta bazę wyłącznie przez funkcje web_* (SECURITY DEFINER, z limitami wierszy) jako anon.
-- Bezpośredni odczyt tabel przez PostgREST pozwalał pobrać całą bazę stronami po 1000 wierszy
-- i puszczać zapytania, które kończą się dopiero na limicie 3 s (np. filtr po relationship z politykami RLS).
-- Konta użytkowników (authenticated) nie są używane: strona nie ma logowania, a w auth.users nie ma nikogo.
-- Cofnięcie: ponowne GRANT SELECT na potrzebnych tabelach dla anon/authenticated (polityki RLS zostają bez zmian).

-- 1. Tabele i widoki w public: bez bezpośredniego dostępu dla anon i authenticated.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

-- Nowe tabele i sekwencje tworzone przez postgres nie dostają już automatycznie uprawnień dla anon/authenticated.
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;

-- 2. Stare funkcje z etapu 4 (SECURITY INVOKER, czytały tabele bezpośrednio); strona ich nie używa.
do $$
declare f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('company_profile', 'graph_neighborhood', 'peer_comparison', 'person_profile', 'pkd_ranking',
                        'recent_changes', 'search_all', 'valuation_inputs', 'person_visibility')
  loop
    execute format('revoke execute on function %s from anon, authenticated', f);
  end loop;
end $$;

-- 3. Funkcje web_* zostają dostępne dla anon (z nich korzysta strona); authenticated nie jest potrzebne.
do $$
declare f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'web\_%' and p.prosecdef
  loop
    execute format('revoke execute on function %s from authenticated', f);
  end loop;
end $$;
