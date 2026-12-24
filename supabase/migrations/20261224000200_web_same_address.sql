-- Spółki pod tym samym adresem (kod pocztowy + ulica + numer budynku), jak „pod tym adresem” w serwisach rejestrowych.
-- Mały indeks wyrażeniowy (~2–3 MB przy 60 tys. podmiotów); funkcja dla anon zwraca najwyżej 50 numerów KRS.
create index if not exists entity_address_idx
  on public.entity (postal_code, lower(coalesce(street, '')), lower(building_no))
  where krs is not null and postal_code is not null and building_no is not null;

create or replace function public.web_same_address(krs text, lim int default 12)
returns json
language sql stable security definer set search_path = public as $$
with me as (
  select e.id, e.postal_code, lower(coalesce(e.street, '')) as s, lower(e.building_no) as b
  from public.entity e
  where e.krs = lpad(web_same_address.krs, 10, '0') and e.postal_code is not null and e.building_no is not null
),
same as (
  select o.krs, o.share_capital, o.status
  from me join public.entity o
    on o.postal_code = me.postal_code and lower(coalesce(o.street, '')) = me.s and lower(o.building_no) = me.b
  where o.krs is not null and o.id <> me.id
)
select json_build_object(
  'total', (select count(*) from same),
  'active', (select count(*) from same where status::text = 'active'),
  'krs', coalesce((select json_agg(krs) from (
     select krs from same order by (status::text = 'active') desc, share_capital desc nulls last, krs
     limit least(greatest(coalesce(web_same_address.lim, 12), 1), 50)) t), '[]'::json)
);
$$;
revoke execute on function public.web_same_address(text, int) from public;
grant execute on function public.web_same_address(text, int) to anon, authenticated, service_role;
