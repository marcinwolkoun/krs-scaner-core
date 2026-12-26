-- Odświeżanie etl.web_entity zapisuje tylko zmienione wiersze. Przedtem kasowało i wstawiało całość
-- (~68 tys. wierszy) po każdym przebiegu ETL: tabela puchła do ok. dwukrotnej wielkości i wypadała
-- z pamięci bazy, więc pierwsze wyszukiwanie po przerwie potrafiło przekroczyć limit 3 s.

create or replace function public.refresh_web_entity()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare n integer;
begin
  insert into etl.web_entity as t (id, krs, name_norm, primary_code, section, woj, city, city_norm, status, has_fin, revenue, capital, registered_at, legal_form, nip, regon, board, shareholders, corp_holders, subsidiaries, pkd_count, has_proxy)
  with
  rel as (
    select r.target_entity_id as id,
           count(*) filter (where r.role in ('board_president', 'board_member')) as board,
           count(*) filter (where r.role in ('shareholder', 'general_partner', 'limited_partner', 'founder')) as shareholders,
           count(distinct r.holder_entity_id) filter (where r.role in ('shareholder', 'general_partner', 'limited_partner', 'founder')
                                                       and r.holder_entity_id is not null) as corp_holders,
           bool_or(r.role = 'proxy') as has_proxy
    from relationship r
    where r.valid_to is null
    group by r.target_entity_id
  ),
  subs as (
    select r.holder_entity_id as id, count(distinct r.target_entity_id) as n
    from relationship r
    where r.valid_to is null and r.holder_entity_id is not null and r.holder_entity_id <> r.target_entity_id
      and r.role in ('shareholder', 'general_partner', 'limited_partner', 'founder')
    group by r.holder_entity_id
  ),
  pk as (
    select ep.entity_id as id, count(*) as n
    from entity_pkd ep join pkd_code p on p.id = ep.pkd_id and p.version = '2007'
    where ep.valid_to is null
    group by ep.entity_id
  )
  select e.id, e.krs, e.name_norm, pr.code, pr.section, lower(e.voivodeship), upper(e.city),
         public.normalize_text(e.city), e.status::text,
         exists (select 1 from financial_statement fs where fs.entity_id = e.id and fs.is_effective and not fs.is_consolidated),
         e.latest_revenue, e.share_capital, e.registered_at, e.legal_form::text, e.nip, e.regon,
         least(coalesce(rel.board, 0), 32767), least(coalesce(rel.shareholders, 0), 32767),
         least(coalesce(rel.corp_holders, 0), 32767), least(coalesce(subs.n, 0), 32767),
         least(coalesce(pk.n, 0), 32767), coalesce(rel.has_proxy, false)
  from entity e
  left join public.web_primary_pkd() pr on pr.entity_id = e.id
  left join rel on rel.id = e.id
  left join subs on subs.id = e.id
  left join pk on pk.id = e.id
  where e.krs is not null
  on conflict (id) do update set
    krs = excluded.krs, name_norm = excluded.name_norm, primary_code = excluded.primary_code, section = excluded.section, woj = excluded.woj, city = excluded.city, city_norm = excluded.city_norm, status = excluded.status, has_fin = excluded.has_fin, revenue = excluded.revenue, capital = excluded.capital, registered_at = excluded.registered_at, legal_form = excluded.legal_form, nip = excluded.nip, regon = excluded.regon, board = excluded.board, shareholders = excluded.shareholders, corp_holders = excluded.corp_holders, subsidiaries = excluded.subsidiaries, pkd_count = excluded.pkd_count, has_proxy = excluded.has_proxy
  where (t.krs, t.name_norm, t.primary_code, t.section, t.woj, t.city, t.city_norm, t.status, t.has_fin, t.revenue, t.capital, t.registered_at, t.legal_form, t.nip, t.regon, t.board, t.shareholders, t.corp_holders, t.subsidiaries, t.pkd_count, t.has_proxy)
     is distinct from
        (excluded.krs, excluded.name_norm, excluded.primary_code, excluded.section, excluded.woj, excluded.city, excluded.city_norm, excluded.status, excluded.has_fin, excluded.revenue, excluded.capital, excluded.registered_at, excluded.legal_form, excluded.nip, excluded.regon, excluded.board, excluded.shareholders, excluded.corp_holders, excluded.subsidiaries, excluded.pkd_count, excluded.has_proxy);

  -- podmioty, które zniknęły z bazy albo straciły numer KRS
  delete from etl.web_entity w
  where not exists (select 1 from entity e where e.id = w.id and e.krs is not null);

  select count(*) into n from etl.web_entity;
  return n;
end;
$function$;
