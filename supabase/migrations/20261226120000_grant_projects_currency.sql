-- Dotacje 2014–2020 z otwartych danych Kohesio (KE): kwoty w euro i dopasowanie po NIP.
-- etl.grant_project to mała tabela działu dotacji (kilka MB); kolumny ze stałą wartością domyślną dodają się bez przepisywania tabeli.
set lock_timeout = '3s';

alter table etl.grant_project add column if not exists currency text not null default 'PLN';
alter table etl.grant_project add column if not exists matched_by text not null default 'name';

-- Dotacje spółki: items[11] = waluta, items[12] = sposób dopasowania; periods z walutą i sumami w niej
-- (okresy mają różne waluty, więc nie sumujemy ich razem: total/eu/value liczą tylko złote).
create or replace function public.web_company_grants(p_krs text)
returns json
language plpgsql stable security definer
set search_path to 'public'
as $function$
declare
  res json;
  eid uuid;
begin
  if p_krs !~ '^\d{1,10}$' then return null; end if;
  select id into eid from entity where krs = lpad(p_krs, 10, '0');
  if eid is null then return null; end if;
  select json_build_object(
    'source', (select json_build_object('url', s.url, 'published', s.published_at) from etl.grant_source s where s.kind = 'projects'),
    'sources', coalesce((select json_object_agg(case s.kind when 'projects' then '2021-2027' else '2014-2020' end,
                 json_build_object('url', s.url, 'published', s.published_at))
               from etl.grant_source s where s.kind in ('projects', 'projects2014')), '{}'::json),
    'periods', coalesce((select json_object_agg(x.period, json_build_object('total', x.n, 'eu', x.eu, 'value', x.val, 'currency', x.cur, 'byNip', x.bynip))
               from (select p.period, count(*) n, coalesce(sum(p.eu_amount), 0) eu, coalesce(sum(p.total_value), 0) val, min(p.currency) cur,
                            count(*) filter (where p.matched_by = 'nip') bynip
                     from etl.grant_project p where p.entity_id = eid group by p.period) x), '{}'::json),
    'total', count(*),
    'eu', coalesce(sum(g.eu_amount) filter (where g.currency = 'PLN'), 0), 'value', coalesce(sum(g.total_value) filter (where g.currency = 'PLN'), 0),
    'items', coalesce(json_agg(json_build_array(g.contract_no, g.title, g.program, g.measure, g.total_value, g.eu_amount, g.eu_rate,
               g.voivodeships, g.starts_on, g.ends_on, g.period, g.currency, g.matched_by)
               order by g.period desc, g.eu_amount desc nulls last) filter (where g.rn <= 200), '[]'::json))
  into res
  from (select p.*, row_number() over (partition by p.period order by p.eu_amount desc nulls last) as rn from etl.grant_project p where p.entity_id = eid) g;
  return res;
end
$function$;

revoke all on function public.web_company_grants(text) from public;
grant execute on function public.web_company_grants(text) to anon;
