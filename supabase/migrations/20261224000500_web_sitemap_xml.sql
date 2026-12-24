-- =====================================================================
-- Mapa witryny profili spółek gotowa jako tekst XML (wiersze <url>).
-- Budowanie 40 tys. adresów w Workerze (JSON → XML) przekraczało limit
-- CPU darmowego Cloudflare (błąd 1102). Teraz baza skleja XML, a Worker
-- tylko go przekazuje; strony po 10 tys. adresów.
-- Nic nie zapisuje; wycofanie = drop function.
-- =====================================================================
create or replace function public.web_sitemap_companies_xml(p_page int, p_origin text, p_size int default 10000)
returns text
language sql stable security definer set search_path = public as $$
  with o as (
    select replace(replace(replace(coalesce(p_origin, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;') as origin,
           least(greatest(coalesce(p_size, 10000), 1), 20000) as size
  ), page as (
    select e.krs, e.slug, e.updated_at::date as d
    from etl.web_entity w join entity e on e.id = w.id, o
    where e.krs is not null and e.slug ~ '^[a-z0-9-]+$'
    order by e.krs
    offset greatest(p_page - 1, 0) * (select size from o) limit (select size from o)
  )
  select coalesce(string_agg('  <url><loc>' || o.origin || '/spolka/' || p.krs || '/' || p.slug || '</loc>'
         || coalesce('<lastmod>' || p.d || '</lastmod>', '') || '</url>', E'\n' order by p.krs), '')
  from page p, o;
$$;
revoke execute on function public.web_sitemap_companies_xml(int, text, int) from public;
grant execute on function public.web_sitemap_companies_xml(int, text, int) to anon, authenticated;
