-- Konkurenci z przetargów: spółki, które wygrywają u tych samych zamawiających w tym samym dziale CPV.
-- Bierzemy 20 par (zamawiający, dział), w których spółka wygrywała najczęściej, z jej 1000 najnowszych ogłoszeń.
-- Wiersz: [krs, nazwa, miasto, ilu wspólnych zamawiających, wygrane konkurenta u nich]
create or replace function public.web_bzp_rivals(p_nip text)
returns json
language plpgsql stable security definer
set search_path to 'public'
as $function$
declare
  res json;
begin
  if p_nip !~ '^\d{10}$' then return null; end if;
  with mine as materialized (
    select n.id, etl.bzp_buyer_key(n.buyer, n.buyer_city) k, left(n.cpv, 2) d
    from etl.bzp_winner w join etl.bzp_notice n on n.id = w.notice_id
    where w.nip = p_nip::bigint and n.buyer is not null and n.cpv is not null order by n.published desc limit 1000
  ), top as materialized (
    select k, d, count(*) c from mine group by 1, 2 order by c desc, k limit 20
  ), others as (
    select w.nip, t.k, count(*) c
    from top t
    cross join lateral (select n.id from etl.bzp_notice n where etl.bzp_buyer_key(n.buyer, n.buyer_city) = t.k and left(n.cpv, 2) = t.d limit 400) n
    join etl.bzp_winner w on w.notice_id = n.id
    where w.nip <> p_nip::bigint group by 1, 2
  ), r as (
    select nip, count(distinct k) b, sum(c) c from others group by 1
  )
  select json_build_object('buyers', (select count(distinct k) from top),
    'items', coalesce((select json_agg(json_build_array(krs, name, city, b, c) order by b desc, c desc, krs)
      from (select c.krs, c.name, c.city, r.b, r.c from r join etl.bzp_company c on c.nip = r.nip order by r.b desc, r.c desc, c.krs limit 10) x), '[]'::json))
  into res;
  return res;
end
$function$;
revoke all on function public.web_bzp_rivals(text) from public, authenticated;
grant execute on function public.web_bzp_rivals(text) to anon, service_role;
