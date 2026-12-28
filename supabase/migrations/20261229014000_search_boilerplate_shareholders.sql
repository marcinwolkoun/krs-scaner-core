-- 1. Zapytanie z samych słów „spółka z o.o.” liczyło podobieństwo całej bazy (4 s). Wtedy nie szukamy słów osobno w nazwie i mieście.
-- 2. Filtr liczby wspólników (sh_min, sh_max). KRS wymienia tylko wspólników z co najmniej 10% kapitału.
do $do$
declare
  d text := pg_get_functiondef('public.web_text_hits(text)'::regprocedure);
  n text;
begin
  n := replace(d, 'if cardinality(core) >= 2 then
    sql :=', 'if cardinality(core) >= 2 and not core <@ stop then
    sql :=');
  if n = d and d not like '%cardinality(core) >= 2 and not core <@ stop%' then raise exception 'web_text_hits: nie znaleziono gałęzi z miastem'; end if;
  execute n;

  d := pg_get_functiondef('public.web_filter_sql(jsonb)'::regprocedure);
  n := replace(d, '  c := c || case p->>''grp''', '  if p->>''sh_min'' is not null then c := c || format(''w.shareholders >= %s'', (p->>''sh_min'')::int); end if;
  if p->>''sh_max'' is not null then c := c || format(''w.shareholders between 1 and %s'', (p->>''sh_max'')::int); end if;
  c := c || case p->>''grp''');
  if n = d then raise exception 'web_filter_sql: nie znaleziono filtra grupy'; end if;
  execute n;
end $do$;
