-- Dotacje unijne, cz. 2: roczne harmonogramy naborów programów i dotacje z lat 2014–2020.
-- etl.grant_call (własna mała tabela działu dotacji, kilkaset wierszy) dostaje kolumnę origin:
--   'list' = miesięczne zestawienie MFiPR, 'schedule' = harmonogram programu (planowany nabór).
-- etl.grant_schedule: pozycje listy harmonogramów (link do pliku; PDF-y tylko jako link).
-- Dotacje 2014–2020 trafiają do istniejącej etl.grant_project z period = '2014-2020' (bez zmian schematu).
set lock_timeout = '3s';

alter table etl.grant_call add column if not exists origin text not null default 'list';

create table if not exists etl.grant_schedule (
  url text primary key,
  title text not null,
  label text not null,
  scope text not null,
  voivodeship text,
  program text not null,
  file_type text not null,
  published_month date,
  rows int not null default 0,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now()
);

-- Nabory: elementy items jak dotąd (indeksy 0–18) + [19] origin; schedules = linki do harmonogramów.
create or replace function public.web_grant_calls()
returns json
language plpgsql stable security definer
set search_path to 'public'
as $function$
declare
  res json;
begin
  select json_build_object(
    'sources', coalesce((select json_object_agg(s.kind, json_build_object('url', s.url, 'published', s.published_at, 'loaded', s.loaded_at))
                         from etl.grant_source s where s.kind not in ('projects', 'projects2014')), '{}'::json),
    'items', coalesce((select json_agg(json_build_array(c.id, c.scope, c.voivodeship, c.program, c.action_no, c.title, c.area, c.mode,
                         c.starts_on, c.ends_on, c.date_note, c.institution, c.budget_pln, c.url, c.url_note, c.for_business, c.target,
                         c.is_new, c.first_seen::date, c.origin)
                         order by c.ends_on nulls last, c.title)
                       from etl.grant_call c
                       where c.ends_on is null or c.ends_on >= current_date - 30), '[]'::json),
    'schedules', coalesce((select json_agg(json_build_array(g.scope, g.voivodeship, g.label, g.url, g.file_type, g.published_month, g.rows)
                         order by g.scope, g.voivodeship nulls first, g.label)
                       from etl.grant_schedule g), '[]'::json))
  into res;
  return res;
end
$function$;

-- Dotacje spółki: oba okresy; periods = liczba i suma UE w każdym okresie, sources = pliki źródłowe.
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
    'periods', coalesce((select json_object_agg(x.period, json_build_object('total', x.n, 'eu', x.eu))
               from (select p.period, count(*) n, coalesce(sum(p.eu_amount), 0) eu from etl.grant_project p where p.entity_id = eid group by p.period) x), '{}'::json),
    'total', count(*), 'eu', coalesce(sum(g.eu_amount), 0), 'value', coalesce(sum(g.total_value), 0),
    'items', coalesce(json_agg(json_build_array(g.contract_no, g.title, g.program, g.measure, g.total_value, g.eu_amount, g.eu_rate,
               g.voivodeships, g.starts_on, g.ends_on, g.period) order by g.eu_amount desc nulls last) filter (where g.rn <= 200), '[]'::json))
  into res
  from (select p.*, row_number() over (order by p.eu_amount desc nulls last) as rn from etl.grant_project p where p.entity_id = eid) g;
  return res;
end
$function$;

revoke all on function public.web_grant_calls() from public;
revoke all on function public.web_company_grants(text) from public;
grant execute on function public.web_grant_calls() to anon;
grant execute on function public.web_company_grants(text) to anon;
