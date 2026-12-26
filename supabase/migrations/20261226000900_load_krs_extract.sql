-- Zapis odpisu KRS jednym wywołaniem. Worker działa na runnerach GitHuba (ok. 0,1 s na rundę do bazy),
-- a jeden odpis to 25–60 zapytań, więc przy zasilaniu całym rejestrem ~95% czasu zajmowało czekanie na sieć.
-- Logika jak dotąd w worker/src/loaders/krs-loader.ts: podmiot, PKD, reprezentacja, powiązania różnicowo
-- (brakujące zamykane datą), ostatni wpis. PESEL nigdy tu nie trafia: worker przekazuje gotowy HMAC.
-- Wycofanie: drop function etl.load_krs_extract(jsonb), etl.resolve_person(jsonb), etl.resolve_holder(jsonb).

create or replace function etl.resolve_person(p jsonb)
returns uuid
language plpgsql
set search_path to 'public'
as $function$
declare
  k text := p->>'key';
  h bytea := decode(p->>'hmac', 'hex');
  hits uuid[];
  r uuid;
begin
  if (p->>'anon')::boolean then
    -- osoba zanonimizowana przez API KRS: osobny rekord w obrębie jednej spółki
    select person_id into r from etl.person_alias where alias_key = k;
    if r is not null then return r; end if;
    select id into r from person where identity_key = k limit 1;
  elsif h is not null then
    select id into r from person where pesel_hmac = h;
  else
    hits := array(select id from person where identity_key = k limit 2);
    r := hits[1];
    if cardinality(hits) > 1 then
      insert into etl.review_queue (kind, payload) values ('person_ambiguous', jsonb_build_object('key', k, 'candidates', to_jsonb(hits)));
    end if;
  end if;
  if r is not null then return r; end if;
  insert into person (first_name, second_names, last_name, pesel_hmac, identity_key, identity_confidence, citizenship)
  values (p->>'first', p->>'second', p->>'last', h, k, (p->>'conf')::numeric, p->>'citizenship')
  returning id into r;
  return r;
end;
$function$;

create or replace function etl.resolve_holder(h jsonb)
returns uuid
language plpgsql
set search_path to 'public'
as $function$
declare
  r uuid;
  has_id boolean := coalesce(h->>'krs', h->>'regon', h->>'nip') is not null;
  -- bez polskiego identyfikatora: zagraniczny albo nieustalony ('ZZ')
  c text := coalesce(h->>'country', case when has_id then 'PL' else 'ZZ' end);
begin
  if h->>'krs' is not null then select id into r from entity where krs = (h->>'krs')::bpchar; end if;
  if r is null and h->>'regon' is not null then select id into r from entity where regon = h->>'regon'; end if;
  if r is null and not has_id then
    -- po nazwie, żeby nie dublować
    select id into r from entity where krs is null and regon is null and nip is null
      and name_norm = normalize_text(h->>'name') and country = c::bpchar limit 1;
  end if;
  if r is not null then return r; end if;
  insert into entity (registry, krs, regon, nip, country, name, legal_form)
  values ((case when c <> 'PL' then 'foreign' when h->>'krs' is not null then 'krs_p' else 'none' end)::registry_type,
          h->>'krs', h->>'regon', h->>'nip', c, h->>'name', (case when c <> 'PL' then 'foreign_company' else 'other' end)::legal_form)
  on conflict (krs) do update set name = entity.name
  returning id into r;
  -- spółka-matka z KRS: kolejkujemy pobranie jej pełnego odpisu
  if h->>'krs' is not null then
    insert into etl.sync_state (entity_id, source) values (r, 'krs') on conflict do nothing;
  end if;
  return r;
end;
$function$;

create or replace function etl.load_krs_extract(x jsonb)
returns jsonb
language plpgsql
set search_path to 'public'
as $function$
declare
  e jsonb := x->'entity';
  src data_source := (x->>'source')::data_source;
  as_of date := (x->>'as_of')::date;
  eid uuid;
  is_new boolean;
  prim int;
  rel jsonb;
  person uuid;
  holder uuid;
  rid uuid;
  seen uuid[] := '{}';
  existed uuid[];
  added int := 0;
  closed int;
begin
  insert into entity (registry, krs, nip, regon, country, name, legal_form, status, registered_at, deregistered_at,
    share_capital, share_capital_paid, capital_currency, voivodeship, county, municipality, city, postal_code, street,
    building_no, unit_no, teryt_voiv, website, email, last_synced_at)
  values ((e->>'registry')::registry_type, e->>'krs', e->>'nip', e->>'regon', e->>'country', e->>'name',
    (e->>'legal_form')::legal_form, (e->>'status')::entity_status, (e->>'registered_at')::date, (e->>'deregistered_at')::date,
    (e->>'share_capital')::numeric, (e->>'share_capital_paid')::numeric, e->>'capital_currency', e->>'voivodeship', e->>'county',
    e->>'municipality', e->>'city', e->>'postal_code', e->>'street', e->>'building_no', e->>'unit_no', e->>'teryt_voiv',
    e->>'website', e->>'email', now())
  on conflict (krs) do update set
    nip = coalesce(excluded.nip, entity.nip), regon = coalesce(excluded.regon, entity.regon),
    name = excluded.name, legal_form = excluded.legal_form, status = excluded.status,
    registered_at = excluded.registered_at, deregistered_at = excluded.deregistered_at,
    share_capital = excluded.share_capital, share_capital_paid = excluded.share_capital_paid,
    voivodeship = excluded.voivodeship, county = excluded.county, municipality = excluded.municipality,
    city = excluded.city, postal_code = excluded.postal_code, street = excluded.street,
    building_no = excluded.building_no, unit_no = excluded.unit_no, teryt_voiv = excluded.teryt_voiv,
    website = excluded.website, email = excluded.email, last_synced_at = now()
  returning id, (xmax = 0) into eid, is_new;

  -- PKD: zastępujemy aktualny zestaw z tego źródła ([[pkd_id, czy_przeważający], …])
  if jsonb_array_length(coalesce(x->'pkd', '[]')) > 0 then
    update entity_pkd set valid_to = current_date where entity_id = eid and source = src and valid_to is null;
    delete from entity_pkd where entity_id = eid and source = src and valid_to = current_date and valid_from = current_date;
    insert into entity_pkd (entity_id, pkd_id, is_primary, source, valid_from)
      select eid, (p->>0)::int, bool_or((p->>1)::boolean), src, current_date from jsonb_array_elements(x->'pkd') p group by 1, 2
      on conflict (entity_id, pkd_id, source) do update set is_primary = excluded.is_primary, valid_to = null;
    select (p->>0)::int into prim from jsonb_array_elements(x->'pkd') p where (p->>1)::boolean limit 1;
    if prim is not null then update entity set primary_pkd_id = prim where id = eid and primary_pkd_id is distinct from prim; end if;
  end if;

  if jsonb_typeof(x->'representation') = 'object' then
    insert into entity_representation (entity_id, body_name, representation_rule)
    values (eid, x->'representation'->>'body', x->'representation'->>'rule')
    on conflict (entity_id) do update set body_name = excluded.body_name, representation_rule = excluded.representation_rule, updated_at = now()
    where (entity_representation.body_name, entity_representation.representation_rule) is distinct from (excluded.body_name, excluded.representation_rule);
  end if;

  -- krawędzie z tego źródła sprzed zapisu (bez beneficjentów z CRBR)
  existed := array(select id from relationship where target_entity_id = eid and source = src and valid_to is null and role <> 'beneficial_owner');
  for rel in select * from jsonb_array_elements(coalesce(x->'rels', '[]')) loop
    person := null; holder := null;
    if jsonb_typeof(rel->'person') = 'object' then person := etl.resolve_person(rel->'person');
    else holder := etl.resolve_holder(rel->'entity'); end if;
    continue when holder = eid; -- udziały własne to nie powiązanie

    select r.id into rid from relationship r
    where r.target_entity_id = eid and r.source = src and r.valid_to is null and r.role = (rel->>'role')::relation_role
      and (r.holder_person_id = person or r.holder_entity_id = holder) limit 1;
    if rid is not null then
      if rid = any(seen) then continue; end if;
      seen := seen || rid;
      update relationship r set function_title = rel->>'title', shares_count = (rel->>'shares_count')::numeric,
        shares_value = (rel->>'shares_value')::numeric, ownership_pct = (rel->>'pct')::numeric, is_sole_shareholder = (rel->>'sole')::boolean
      where r.id = rid and (r.function_title, r.shares_count, r.shares_value, r.ownership_pct, r.is_sole_shareholder)
        is distinct from (rel->>'title', (rel->>'shares_count')::numeric(20,0), (rel->>'shares_value')::numeric(20,2), (rel->>'pct')::numeric(7,4), (rel->>'sole')::boolean);
    else
      insert into relationship (target_entity_id, holder_person_id, holder_entity_id, role, function_title,
        shares_count, shares_value, ownership_pct, voting_pct, is_sole_shareholder, valid_from, source, source_ref)
      values (eid, person, holder, (rel->>'role')::relation_role, rel->>'title', (rel->>'shares_count')::numeric, (rel->>'shares_value')::numeric,
        (rel->>'pct')::numeric, (rel->>'voting')::numeric, (rel->>'sole')::boolean,
        coalesce((rel->>'valid_from')::date, case when is_new then (e->>'registered_at')::date else as_of end), src, rel->>'ref')
      returning id into rid;
      seen := seen || rid;
      added := added + 1;
    end if;
  end loop;
  update relationship set valid_to = as_of where id = any(existed) and not id = any(seen);
  get diagnostics closed = row_count;

  if x->'entry'->>'no' is not null and x->'entry'->>'date' is not null then
    insert into krs_entry (entity_id, entry_no, entry_date, court, case_signature)
    values (eid, (x->'entry'->>'no')::int, (x->'entry'->>'date')::date, x->'entry'->>'court', x->'entry'->>'signature')
    on conflict (entity_id, entry_no) do nothing;
  end if;
  return jsonb_build_object('id', eid, 'created', is_new, 'added', added, 'closed', closed);
end;
$function$;

revoke all on function etl.resolve_person(jsonb), etl.resolve_holder(jsonb), etl.load_krs_extract(jsonb) from public;
grant execute on function etl.resolve_person(jsonb), etl.resolve_holder(jsonb), etl.load_krs_extract(jsonb) to etl_worker;
