-- =====================================================================
-- Mapa witryny dla wszystkich profili spółek, w częściach.
-- Profile spółek bez sprawozdań mają już własną treść (dane rejestrowe,
-- historia zmian z odpisu, sygnały, powiązania), więc trafiają do mapy
-- witryny. Google przyjmuje do 50 000 adresów w jednym pliku, dlatego
-- strona pobiera listę stronami po 40 000 (spolki-1.xml, spolki-2.xml...).
-- Funkcja nic nie zapisuje; wycofanie = drop function.
-- =====================================================================
create or replace function public.web_sitemap_companies_page(p_page int, p_size int default 40000)
returns json
language sql stable security definer set search_path = public as $$
  with base as (
    select e.krs, e.slug, e.updated_at
    from etl.web_entity w join entity e on e.id = w.id
    where e.krs is not null and e.slug is not null
  )
  select json_build_object(
    'total', (select count(*) from base),
    'rows', coalesce((
      select json_agg(json_build_array(b.krs, b.slug, b.updated_at::date) order by b.krs)
      from (select * from base order by krs offset greatest(p_page - 1, 0) * least(greatest(p_size, 1), 45000) limit least(greatest(p_size, 1), 45000)) b
    ), '[]'::json)
  );
$$;
revoke execute on function public.web_sitemap_companies_page(int, int) from public;
grant execute on function public.web_sitemap_companies_page(int, int) to anon, authenticated;
