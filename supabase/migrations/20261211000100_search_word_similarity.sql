-- =====================================================================
-- KRS Scaner :: wyszukiwarka – dopasowanie fragmentu nazwy
-- Pełne nazwy spółek są długie ("KODWERK SPÓŁKA Z OGRANICZONĄ
-- ODPOWIEDZIALNOŚCIĄ"), więc zwykłe similarity() dla krótkiego zapytania
-- spada poniżej progu. word_similarity (operator <%) porównuje zapytanie
-- z najlepiej pasującym fragmentem nazwy i korzysta z tych samych indeksów GIN.
-- =====================================================================
create or replace function public.search_all(q text, max_results integer default 20)
returns table (kind text, id uuid, label text, sublabel text, score real)
language sql stable security invoker set search_path = public, extensions as $$
  with norm as (
    select public.normalize_text(q) as nq, regexp_replace(q, '[^0-9]', '', 'g') as digits
  ),
  by_id as (
    select 'entity'::text, e.id, e.name, coalesce('KRS ' || e.krs, 'NIP ' || e.nip), 1.0::real
    from public.entity e, norm
    where length(norm.digits) in (9, 10, 14) and norm.digits in (e.krs, e.nip, e.regon)
  ),
  name_hits as (
    select e.id, word_similarity(norm.nq, e.name_norm) as s
    from public.entity e, norm where norm.nq <% e.name_norm
    union all
    select h.entity_id, word_similarity(norm.nq, h.name_norm) * 0.9
    from public.entity_name_history h, norm where norm.nq <% h.name_norm
  ),
  by_name as (
    select 'entity'::text, e.id, e.name, coalesce('KRS ' || e.krs, 'NIP ' || e.nip),
           -- przy remisie wyżej spółki aktywne i większe
           (max(n.s) + case when e.status = 'active' then 0.01 else 0 end)::real
    from name_hits n join public.entity e on e.id = n.id
    group by e.id
  ),
  by_person as (
    select 'person'::text, p.id, p.first_name || ' ' || p.last_name,
           (select string_agg(distinct e.name, ', ')
              from public.relationship r join public.entity e on e.id = r.target_entity_id
             where r.holder_person_id = p.id and r.valid_to is null),
           (word_similarity(norm.nq, p.full_name_norm) * 0.95)::real
    from public.person p, norm
    where norm.nq <% p.full_name_norm
  )
  select * from (
    select * from by_id union all select * from by_name union all select * from by_person
  ) x
  order by 5 desc, 3
  limit max_results;
$$;
