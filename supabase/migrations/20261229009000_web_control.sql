-- Kto kontroluje spółkę: łańcuch wspólników z ponad 50% udziałów w górę i spółki kontrolowane w dół (najwyżej 8 szczebli).
-- Dane tylko z aktualnych wpisów KRS. Osoba fizyczna jest zwracana wyłącznie jako rodzaj, bez danych.
-- end: company = szczyt to spółka z KRS bez większościowego wspólnika w rejestrze, foreign = podmiot spoza KRS,
--      person = osoba fizyczna, several = kilku wspólników po ponad 50% (współwłasność albo stary wpis), loop = udziały krzyżowe.
-- Nazwę podmiotu spoza KRS podajemy tylko, gdy wygląda na firmę (etl.foreign_kind), bo bywa tam wpisana osoba.
-- Wycofanie: usunąć funkcję.
create or replace function public.web_control(p_krs text) returns json
language plpgsql stable security definer set search_path to 'public' as $$
declare
  me record; cur record; m record;
  seen uuid[]; chain jsonb := '[]'; v_eff numeric := 100; stop text := 'none'; down json;
begin
  select e.id, e.krs, e.legal_form::text as lf into me from entity e where e.krs = lpad(p_krs, 10, '0')::bpchar;
  if me.id is null then return null; end if;
  seen := array[me.id]; cur := me;
  for i in 1..8 loop
    select count(*) as n, (array_agg(r.holder_entity_id))[1] as holder, bool_or(r.holder_person_id is not null) as person, max(r.ownership_pct) as pct
      into m from relationship r
      where r.target_entity_id = cur.id and r.valid_to is null and r.role = 'shareholder' and r.ownership_pct > 50 and r.ownership_pct <= 100;
    if m.n = 0 then stop := case when i = 1 then 'none' else 'company' end; exit; end if;
    if m.n > 1 then stop := 'several'; exit; end if;
    v_eff := v_eff * m.pct / 100;
    if m.person then
      stop := 'person'; chain := chain || jsonb_build_object('kind', 'person', 'pct', m.pct); exit;
    end if;
    if m.holder = any(seen) then stop := 'loop'; exit; end if;
    seen := seen || m.holder;
    select e.id, e.krs, e.slug, e.name, e.status::text as status, e.registry::text as registry into cur from entity e where e.id = m.holder;
    chain := chain || jsonb_build_object('kind', 'company', 'krs', cur.krs, 'slug', cur.slug, 'name', case when cur.krs is not null or (cur.registry = 'foreign' and etl.foreign_kind(cur.name) is not null) then cur.name end, 'pct', m.pct, 'status', cur.status);
    if cur.krs is null then stop := 'foreign'; exit; end if;
    stop := 'company';
  end loop;

  with recursive d as (
    select r.target_entity_id as id, r.ownership_pct as pct, r.ownership_pct::numeric as eff, 1 as lvl, array[me.id, r.target_entity_id] as path
    from relationship r where r.holder_entity_id = me.id and r.valid_to is null and r.role = 'shareholder' and r.ownership_pct > 50 and r.ownership_pct <= 100 and r.target_entity_id <> me.id
    union all
    select r.target_entity_id, r.ownership_pct, d.eff * r.ownership_pct / 100, d.lvl + 1, d.path || r.target_entity_id
    from d join relationship r on r.holder_entity_id = d.id
    where d.lvl < 8 and r.valid_to is null and r.role = 'shareholder' and r.ownership_pct > 50 and r.ownership_pct <= 100 and r.target_entity_id <> all(d.path)
  ), u as (select distinct on (id) id, pct, eff, lvl from d order by id, lvl)
  select json_build_object('direct', count(*) filter (where lvl = 1), 'total', count(*),
    'rows', coalesce((select json_agg(json_build_array(e.krs, e.slug, e.name, round(t.eff, 2), t.lvl, e.status) order by t.lvl, e.share_capital desc nulls last, e.krs)
      from (select u.*, x.share_capital from u join entity x on x.id = u.id order by u.lvl, x.share_capital desc nulls last, x.krs limit 30) t join entity e on e.id = t.id), '[]'::json))
    into down from u;
  return json_build_object('up', chain, 'end', stop, 'effective', case when jsonb_array_length(chain) > 0 then round(v_eff, 2) end, 'down', down);
end;
$$;
revoke all on function public.web_control(text) from public;
grant execute on function public.web_control(text) to anon, authenticated;
