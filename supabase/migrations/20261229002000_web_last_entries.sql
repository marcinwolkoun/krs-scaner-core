-- Najnowszy wpis w KRS i status dla do 200 spółek naraz (API: ostatnia-zmiana). Zimny dysk: ok. 0,4 s dla 200.
create or replace function public.web_last_entries(p_krs text[]) returns json
language sql stable security definer set search_path to 'public' as $$
  with inp as (
    select distinct lpad(regexp_replace(x, '[^0-9]', '', 'g'), 10, '0')::bpchar as krs from unnest(p_krs[1:200]) x
  )
  select coalesce(json_agg(json_build_array(e.krs, e.name, e.status, k.entry_no, k.entry_date) order by k.entry_date desc nulls last, e.krs), '[]'::json)
  from inp
  join entity e on e.krs = inp.krs
  left join lateral (
    select k.entry_no, k.entry_date from krs_entry k
    where k.entity_id = e.id and k.entry_date <= current_date
    order by k.entry_date desc, k.entry_no desc limit 1
  ) k on true;
$$;
revoke all on function public.web_last_entries(text[]) from public;
grant execute on function public.web_last_entries(text[]) to anon, authenticated, service_role;
