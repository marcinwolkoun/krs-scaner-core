-- Mapa strony po granicach numerów KRS. Dotąd część N liczyła OFFSET od początku tabeli: przy 230 tys. spółek
-- ostatnia trwała 3,6 s, a przy całym KRS przekroczyłaby limit 5 s. Granice części (co 10 000 spółek) liczy odświeżanie wyszukiwarki.
-- Wycofanie: treść web_sitemap_companies_xml z poprzedniej migracji i refresh_web_meta bez refresh_sitemap_pages.
create table if not exists etl.sitemap_page (page int primary key, from_krs text not null);
alter table etl.sitemap_page enable row level security;

create or replace function etl.refresh_sitemap_pages() returns int
language sql security definer set search_path = '' as $$
  with r as (
    select w.krs::text as krs, row_number() over (order by w.krs) - 1 as rn from etl.web_entity w where w.krs is not null
  ), up as (
    insert into etl.sitemap_page (page, from_krs) select (rn / 10000)::int + 1, krs from r where rn % 10000 = 0
    on conflict (page) do update set from_krs = excluded.from_krs returning 1
  )
  select count(*)::int from up;
$$;
revoke all on function etl.refresh_sitemap_pages() from public;

create or replace function public.web_sitemap_companies_xml(p_page integer, p_origin text, p_size integer default 10000)
returns text language sql stable security definer set search_path to 'public' as $$
  with o as (
    select replace(replace(replace(coalesce(p_origin, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;') as origin
  ), page as (
    select e.krs, e.slug, e.updated_at::date as d
    from etl.web_entity w join entity e on e.id = w.id
    where w.krs >= (select from_krs::bpchar from etl.sitemap_page where page = p_page)
      and w.krs < coalesce((select from_krs::bpchar from etl.sitemap_page where page = p_page + 1), '9999999999'::bpchar)
      and e.slug ~ '^[a-z0-9-]+$'
    order by w.krs limit 45000
  )
  select coalesce(string_agg('  <url><loc>' || o.origin || '/spolka/' || p.krs || '/' || p.slug || '</loc>'
         || coalesce('<lastmod>' || p.d || '</lastmod>', '') || '</url>', E'\n' order by p.krs), '')
  from page p, o;
$$;

do $$
declare d text := pg_get_functiondef('public.refresh_web_meta()'::regprocedure);
begin
  if position('refresh_sitemap_pages' in d) = 0 then
    d := replace(d, '  perform public.refresh_web_foreign();', '  perform public.refresh_web_foreign();
  perform etl.refresh_sitemap_pages();');
    if position('refresh_sitemap_pages' in d) = 0 then raise exception 'refresh_web_meta ma inną treść niż oczekiwana'; end if;
    execute d;
  end if;
end $$;

select etl.refresh_sitemap_pages();
