-- =====================================================================
-- KRS Scaner :: 1229-0330 :: Pierwsza strona wyników przy wąskich filtrach
-- Przy małej liczbie trafień baza szła po indeksie kapitału i odrzucała nawet 20 tys. spółek, zanim
-- zebrała 50 wyników (tyle samo odczytów z dysku, gdy pamięć jest zimna). Gdy trafień jest najwyżej
-- 5000, najpierw wybieramy je z filtra, potem sortujemy. Wyniki i kolejność się nie zmieniają.
-- =====================================================================
set lock_timeout = '3s';

do $m$
declare d text := pg_get_functiondef('public.web_query(jsonb)'::regprocedure); o text := d;
begin
  if d like '%offset 0) w%' then return; end if;
  d := replace(d, E'  ordsql := case ord\n', E'  if not hasq and total <= 5000 then\n'
    || E'    src := format(''(select * from etl.web_entity w where %s offset 0) w'', cond);\n    cond := ''true'';\n  end if;\n\n  ordsql := case ord\n');
  if d = o then raise exception 'web_query ma inną treść niż oczekiwana'; end if;
  execute d;
end $m$;
