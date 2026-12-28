-- =====================================================================
-- KRS Scaner :: 1229-0340 :: Kolejne strony i eksport bez czytania połowy tabeli
-- /eksport.csv?woj=opolskie (500 wierszy) szedł po indeksie kapitału i sprawdzał w tabeli ponad 100 tys.
-- spółek z całej Polski: 15–23 s z zimnej pamięci, limit 5 s, błąd 500. Teraz najpierw z indeksu
-- web_entity_facets bierzemy wartość graniczną (kapitał ostatniego potrzebnego wiersza), a z tabeli
-- tylko spółki od tej wartości. Szeroki filtr i początek listy idą jak dotąd, bo tam indeks wystarcza.
-- =====================================================================
set lock_timeout = '3s';

do $m$
declare
  d text := pg_get_functiondef('public.web_query(jsonb)'::regprocedure);
  o text := d;
begin
  if d like '%cutcol%' then return; end if;
  d := replace(d, E'  if not hasq and total <= 5000 then\n', $n$  -- wartość graniczna: tylko gdy przejście po indeksie kolejności sprawdziłoby ponad 1000 spółek
  if not hasq and total > 0 and (off + lim) * (select greatest(max(c.total), 1) from etl.web_facets c where c.key = '') / total > 1000 then
    cutcol := case ord when 'capital' then 'capital' when 'capital_asc' then 'capital' when 'newest' then 'registered_at' when 'oldest' then 'registered_at' end;
    if cutcol is not null then
      cutdir := case when ord in ('capital', 'newest') then 'desc' else 'asc' end;
      execute format('select k::text from (select w.%1$I as k from etl.web_entity w where %2$s offset 0) x order by x.k %3$s nulls last offset %4$s limit 1',
                     cutcol, cond, cutdir, off + lim - 1) into cut;
      if cut is not null then
        cond := cond || format(' and w.%I %s %L', cutcol, case cutdir when 'desc' then '>=' else '<=' end, cut);
      end if;
    end if;
  end if;
  if not hasq and (total <= 5000 or cut is not null) then
$n$);
  d := replace(d, E'  metrics json;\nbegin\n', E'  metrics json;\n  cutcol text;\n  cutdir text;\n  cut text;\nbegin\n');
  if d = o or d not like '%cut text;%' or d not like '%or cut is not null%' then raise exception 'web_query ma inną treść niż oczekiwana'; end if;
  execute d;
end $m$;
