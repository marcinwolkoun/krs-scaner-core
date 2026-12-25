-- Wyszukiwarka: filtr adresu siedziby (kod pocztowy albo ulica z numerem), jak „registered office address”
-- w wyszukiwarkach rejestrów (np. Companies House). Bez nowych indeksów: kod pocztowy korzysta z entity_address_idx,
-- ulica przegląda tabelę entity (ok. 60 tys. wierszy, ok. 50 ms; translate zamiast normalize_text, które trwa > 1 s).

create or replace function public.web_address_hits(addr text)
returns table(id uuid)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  a text := btrim(coalesce(addr, ''));
  d text := regexp_replace(a, '[^0-9]', '', 'g');
  num text;
  st text;
begin
  if a ~ '^[0-9]{2}-?[0-9]{3}$' then
    return query select e.id from entity e where e.krs is not null and e.postal_code = substr(d, 1, 2) || '-' || substr(d, 3, 3);
    return;
  end if;
  if a ~ '^[0-9]{2}-?[0-9]{0,2}$' then
    return query select e.id from entity e where e.krs is not null and e.postal_code like substr(d, 1, 2) || '-' || substr(d, 3) || '%';
    return;
  end if;
  num := lower(substring(a from '([0-9]+[a-zA-Z]?)(\s*/\s*[0-9a-zA-Z]+)?\s*$'));
  st := btrim(regexp_replace(a, '\s*[0-9]+[a-zA-Z]?(\s*/\s*[0-9a-zA-Z]+)?\s*$', ''));
  st := btrim(regexp_replace(st, '^(ul|al|pl|os|ulica|aleja|plac|osiedle)\.?\s+', '', 'i'));
  st := btrim(regexp_replace(translate(lower(st), 'ąćęłńóśźż', 'acelnoszz'), '\s+', ' ', 'g'));
  if length(st) < 3 then return; end if;
  return query
    select e.id from entity e
    where e.krs is not null and e.street is not null
      and translate(lower(e.street), 'ąćęłńóśźż', 'acelnoszz') like '%' || st || '%'
      and (num is null or lower(e.building_no) = num);
end;
$$;
revoke execute on function public.web_address_hits(text) from public, anon, authenticated;

create or replace function public.web_filter(p jsonb)
returns setof etl.web_entity
language sql
stable
security definer
set search_path = public
as $$
with prm as (
  select btrim(coalesce(p->>'q', '')) <> '' as hasq,
         nullif(p->>'pkd', '') as pkd,
         case when jsonb_typeof(p->'status') = 'array' and jsonb_array_length(p->'status') > 0
              then array(select jsonb_array_elements_text(p->'status')) end as st,
         case when jsonb_typeof(p->'form') = 'array' and jsonb_array_length(p->'form') > 0
              then array(select jsonb_array_elements_text(p->'form')) end as fm
)
select w.*
from etl.web_entity w, prm
where (not prm.hasq or w.id in (select h.id from public.web_text_hits(p->>'q') h))
  and (prm.pkd is null or case when prm.pkd ~ '^[A-Z]$' then w.section = prm.pkd else w.primary_code like prm.pkd || '%' end)
  and (nullif(p->>'woj', '') is null or w.woj = lower(p->>'woj'))
  and (nullif(p->>'city', '') is null or w.city = upper(p->>'city'))
  and (nullif(btrim(p->>'addr'), '') is null or w.id in (select a.id from public.web_address_hits(p->>'addr') a))
  and (prm.st is null or w.status = any(prm.st))
  and (prm.fm is null or w.legal_form = any(prm.fm))
  and (p->>'cap_min' is null or w.capital >= (p->>'cap_min')::numeric)
  and (p->>'cap_max' is null or w.capital <= (p->>'cap_max')::numeric)
  and (p->>'reg_from' is null or w.registered_at >= make_date((p->>'reg_from')::int, 1, 1))
  and (p->>'reg_to' is null or w.registered_at < make_date((p->>'reg_to')::int + 1, 1, 1))
  and (p->>'board_min' is null or w.board >= (p->>'board_min')::int)
  and (p->>'board_max' is null or w.board <= (p->>'board_max')::int)
  and (case p->>'grp'
         when 'any' then w.corp_holders > 0 or w.subsidiaries > 0
         when 'parent' then w.subsidiaries > 0
         when 'sub' then w.corp_holders > 0
         when 'none' then w.corp_holders = 0 and w.subsidiaries = 0
         else true end)
  and (coalesce((p->>'proxy')::boolean, false) = false or w.has_proxy)
  and (p->>'rev_min' is null or w.revenue >= (p->>'rev_min')::numeric)
  and (p->>'rev_max' is null or w.revenue <= (p->>'rev_max')::numeric)
$$;
