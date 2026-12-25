-- Sygnały z danych rejestrowych dla do 100 spółek naraz (profil, raport, sprawdzanie listy).
-- Bez nowych tabel i indeksów: adres przez entity_address_idx, powiązania przez rel_target_idx / rel_holder_ent_idx.
-- Zwraca [[krs, {"addr": liczba innych spółek pod tym adresem w bazie,
--                 "bad": [{"krs","name","status","rel": "holder"|"sub"}] – powiązane kapitałowo spółki w upadłości/likwidacji}]].
create or replace function public.web_registry_signals(krs text[])
returns json
language sql stable security definer
set search_path = public
as $$
  with me as (
    select distinct on (e.id) e.id, e.krs, e.postal_code, lower(coalesce(e.street, '')) s, lower(e.building_no) b
    from unnest(web_registry_signals.krs[1:100]) k
    join entity e on e.krs = lpad(regexp_replace(k, '[^0-9]', '', 'g'), 10, '0')::bpchar
  )
  select coalesce(json_agg(json_build_array(me.krs, json_build_object(
    'addr', case when me.postal_code is null or me.b is null then 0 else (
      select count(*) from entity o
      where o.krs is not null and o.postal_code = me.postal_code and o.building_no is not null
        and lower(coalesce(o.street, '')) = me.s and lower(o.building_no) = me.b and o.id <> me.id) end,
    'bad', coalesce((
      select json_agg(json_build_object('krs', x.krs, 'name', x.name, 'status', x.status::text, 'rel', x.rel))
      from (
        select h.krs, h.name, h.status, 'holder' rel from relationship r join entity h on h.id = r.holder_entity_id
        where r.target_entity_id = me.id and r.valid_to is null and h.status in ('in_bankruptcy', 'in_liquidation')
        union
        select t.krs, t.name, t.status, 'sub' from relationship r join entity t on t.id = r.target_entity_id
        where r.holder_entity_id = me.id and r.valid_to is null and t.status in ('in_bankruptcy', 'in_liquidation')
        limit 10
      ) x), '[]'::json)
  ))), '[]'::json)
  from me;
$$;

revoke all on function public.web_registry_signals(text[]) from public;
grant execute on function public.web_registry_signals(text[]) to anon, service_role;
