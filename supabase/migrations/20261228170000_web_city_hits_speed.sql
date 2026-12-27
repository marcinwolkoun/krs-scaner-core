-- Szybsze szukanie po tekście: spółki z miejscowości zaczynającej się od zapytania z indeksu.
-- web_city_prefix przechodziło po wszystkich miejscowościach w bazie (27.12: ~420 ms z ~430 ms całego web_text_hits)
-- i rosło razem z bazą. web_entity.city_norm trzyma już nazwę miejscowości bez polskich znaków.
create index if not exists web_entity_city_norm on etl.web_entity (city_norm text_pattern_ops);

do $do$
declare
  def text := pg_get_functiondef('public.web_text_hits(text)'::regprocedure);
  old_sql text := $o$select w.id, 0.5::real from public.web_city_prefix(%2$L) c
    join etl.web_entity w on w.woj = c.woj and w.city = c.city$q$$o$;
  new_sql text := $n$select w.id, 0.5::real from etl.web_entity w where w.city_norm like %1$L$q$$n$;
begin
  if position('web_city_prefix' in def) = 0 then return; end if;
  if position(old_sql in def) = 0 then raise exception 'web_text_hits: nie znaleziono fragmentu do zmiany'; end if;
  execute replace(def, old_sql, new_sql);
end $do$;
