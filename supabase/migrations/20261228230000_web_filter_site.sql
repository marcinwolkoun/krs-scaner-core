-- Filtr wyszukiwarki „ma własną stronę internetową” (p.site): spółka podała w KRS adres strony z własną domeną.
-- Zmiana w miejscu: jedna linia dołożona do web_filter_sql przed filtrem dotacji. Ponowne uruchomienie nic nie zmienia.
do $do$
declare
  src text := pg_get_functiondef('public.web_filter_sql(jsonb)'::regprocedure);
  mark text := '  if coalesce((p->>''grant'')::boolean, false) then';
begin
  if position('p->>''site''' in src) > 0 then return; end if;
  if position(mark in src) = 0 then raise exception 'web_filter_sql: brak miejsca na filtr site'; end if;
  execute replace(src, mark,
    '  if coalesce((p->>''site'')::boolean, false) then c := c || ''w.id in (select e.id from public.entity e where e.website is not null and etl.domain_key(e.website) is not null)''::text; end if;' || chr(10) || mark);
end;
$do$;
