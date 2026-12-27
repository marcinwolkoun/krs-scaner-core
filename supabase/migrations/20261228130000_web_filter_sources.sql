-- Nowe filtry wyszukiwarki: tender (any, year), grant, foreign. Zmieniamy obecną definicję web_filter_sql, reszta bez zmian.
do $do$
declare
  d text := pg_get_functiondef('public.web_filter_sql(jsonb)'::regprocedure);
  mark text := '  if p->>''rev_min'' is not null';
  add text := $add$  -- spółki obecne w innych zbiorach: wygrane przetargi (BZP), dotacje unijne, wspólnik spoza Polski
  c := c || case p->>'tender'
    when 'any' then array['w.krs in (select b.krs::bpchar from etl.bzp_company b)']
    when 'year' then array['w.krs in (select b.krs::bpchar from etl.bzp_company b where exists (select 1 from etl.bzp_company_stat s where s.nip = b.nip and s.last >= current_date - 365))']
    else array[]::text[] end;
  if coalesce((p->>'grant')::boolean, false) then c := c || 'w.id in (select g.entity_id from etl.grant_project g)'::text; end if;
  if coalesce((p->>'foreign')::boolean, false) then
    c := c || 'w.krs in (select f.krs::bpchar from etl.web_foreign f where f.built_at = (select max(built_at) from etl.web_foreign))'::text;
  end if;
$add$;
begin
  if position('p->>''tender''' in d) > 0 then return; end if;
  if position(mark in d) = 0 then raise exception 'web_filter_sql: brak miejsca na nowy filtr'; end if;
  execute replace(d, mark, add || mark);
end $do$;
