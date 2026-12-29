-- Szukanie wyników przetargów po przedmiocie zamówienia (/przetargi, zakładka „Ogłoszenia”).
-- Słowa bez odmiany: od 5 liter ucinamy końcówkę i szukamy początku („budowa żłobka” znajdzie „budowę żłobków”).
set lock_timeout = '3s';
create index if not exists bzp_notice_title_fts on etl.bzp_notice using gin (to_tsvector('simple', title)) with (fastupdate = off);
create index if not exists bzp_notice_published on etl.bzp_notice (published desc, id desc);

create or replace function etl.bzp_tsquery(q text)
returns tsquery language sql immutable parallel safe
as $function$
  select to_tsquery('simple', string_agg(case when length(w) >= 7 then left(w, length(w) - 2) when length(w) >= 5 then left(w, length(w) - 1) else w end || case when length(w) >= 3 then ':*' else '' end, ' & '))
  from (select w from regexp_split_to_table(lower(left(coalesce(q, ''), 80)), '[^[:alnum:]]+') w where w <> '' limit 8) x;
$function$;

-- p: q, year, cpv, page (50 na stronę). Wiersze jak w web_bzp_buyer. 51. wiersz znaczy, że jest następna strona.
create or replace function public.web_bzp_search(p json)
returns json
language plpgsql stable security definer
set search_path to 'public'
set enable_seqscan to off
as $function$
declare
  res json;
  cond text;
  ids int[];
  y int := case when p->>'year' ~ '^\d{4}$' then (p->>'year')::int end;
  c text := case when p->>'cpv' ~ '^\d{1,2}$' then lpad(p->>'cpv', 2, '0') end;
  tq tsquery := etl.bzp_tsquery(p->>'q');
  pg int := least(greatest(coalesce(case when p->>'page' ~ '^\d{1,3}$' then (p->>'page')::int end, 1), 1), 20);
begin
  cond := case when tq is not null then ' and to_tsvector(''simple'', n.title) @@ $1' else '' end
    || case when y is not null then ' and n.published between make_date($2, 1, 1) and make_date($2, 12, 31)' else '' end
    || case when c is not null then ' and n.cpv like $3 || ''%''' else '' end;
  if tq is not null then
    -- rzadkie słowo: komplet trafień z indeksu GIN; częste (3000 i więcej): idziemy od najnowszych, bo 50 zbierze się szybko
    execute 'select array(select n.id from etl.bzp_notice n where true' || cond || ' limit 3000)' into ids using tq, y, c;
    if cardinality(ids) < 3000 then cond := ' and n.id = any($5)'; end if;
  end if;
  execute 'select coalesce(json_agg(json_build_array(x.object_id, x.published, x.title, x.buyer, x.buyer_city, x.cpv, x.value, x.winners, x.consortium, etl.bzp_buyer_key(x.buyer, x.buyer_city)::text,
      (select json_agg(json_build_array(c.krs, c.name) order by c.name) from etl.bzp_winner w join etl.bzp_company c on c.nip = w.nip where w.notice_id = x.id)) order by x.published desc, x.id desc), ''[]''::json)
    from (select * from etl.bzp_notice n where true' || cond || ' order by n.published desc, n.id desc limit 51 offset $4) x'
  into res using tq, y, c, (pg - 1) * 50, ids;
  return json_build_object('from', (select min(day) from etl.bzp_day), 'to', (select max(day) from etl.bzp_day),
    'years', (select json_agg(x.year order by x.year desc) from (select distinct year from etl.bzp_buyer_stat) x), 'items', res);
end
$function$;
revoke all on function public.web_bzp_search(json) from public, authenticated;
grant execute on function public.web_bzp_search(json) to anon, service_role;
