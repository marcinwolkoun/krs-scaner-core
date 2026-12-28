-- Ostatnie złożone sprawozdanie przy spółce na listach, w API i w eksporcie: [koniec okresu, liczba złożonych].
-- null zamiast pary = listy złożonych sprawozdań jeszcze nie odczytano z odpisu.

-- Filtr „zalegające” bez innych warunków czytał całą tabelę (12 s przy 308 tys. spółek); z indeksem jest natychmiastowy.
create index if not exists web_entity_fs_due on etl.web_entity (fs_due) where fs_due is not null;

do $$
declare d text;
begin
  d := pg_get_functiondef('public.web_company_rows(uuid[])'::regprocedure);
  if d like '%fs_last_end%' then return; end if;
  d := replace(d, 'e.municipality, e.county, e.voivodeship
  from entity e', 'e.municipality, e.county, e.voivodeship, e.fs_count, e.fs_last_end
  from entity e');
  d := replace(d, 'last_entry.d, fin.f
  )', 'last_entry.d, fin.f,
    case when e.fs_count is null then null else json_build_array(e.fs_last_end, e.fs_count) end
  )');
  if (length(d) - length(replace(d, 'fs_last_end', ''))) / 11 <> 2 then raise exception 'web_company_rows: nie znaleziono miejsca na zmianę'; end if;
  execute d;
end $$;
