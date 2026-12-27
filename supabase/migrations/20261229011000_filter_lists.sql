-- Filtr branży i województwa przyjmuje listę po przecinku („55,56”, „mazowieckie,łódzkie”).
-- Pojedyncza wartość daje dokładnie ten sam warunek co wcześniej, bo web_query rozpoznaje po nim gotowe liczniki (etl.web_facets).
do $do$
declare
  d text := pg_get_functiondef('public.web_filter_sql(jsonb)'::regprocedure);
  n text;
begin
  n := replace(d, $a$case when v ~ '^[A-Z]$' then k.section::text = v else starts_with(k.code, v) end order by k.id$a$,
    $b$exists (select 1 from unnest(string_to_array(v, ',')) x(c) where x.c <> '' and case when x.c ~ '^[A-Z]$' then k.section::text = x.c else starts_with(k.code, x.c) end) order by k.id$b$);
  if n = d then raise exception 'web_filter_sql: nie znaleziono warunku pkd_any'; end if;
  d := n;
  n := replace(d, $a$  elsif v ~ '^[A-Z]$' then c := c || format('w.section = %L', v);$a$,
    $b$  elsif v like '%,%' then
    c := c || coalesce((select '(' || string_agg(case when x.c ~ '^[A-Z]$' then format('w.section = %L', x.c) else format('w.primary_code like %L', x.c || '%') end, ' or ') || ')'
                        from unnest(string_to_array(v, ',')) x(c) where x.c <> ''), 'true');
  elsif v ~ '^[A-Z]$' then c := c || format('w.section = %L', v);$b$);
  if n = d then raise exception 'web_filter_sql: nie znaleziono warunku pkd'; end if;
  d := n;
  n := replace(d, $a$  if nullif(p->>'woj', '') is not null then c := c || format('w.woj = %L', lower(p->>'woj')); end if;$a$,
    $b$  if p->>'woj' like '%,%' then c := c || format('w.woj = any(%L::text[])', array_remove(string_to_array(lower(p->>'woj'), ','), ''));
  elsif nullif(p->>'woj', '') is not null then c := c || format('w.woj = %L', lower(p->>'woj')); end if;$b$);
  if n = d then raise exception 'web_filter_sql: nie znaleziono warunku woj'; end if;
  execute n;
end $do$;
