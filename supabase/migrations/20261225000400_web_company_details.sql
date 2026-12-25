-- Profil spółki: sposób reprezentacji i lista wpisów KRS przez funkcję zamiast odczytu tabel.
-- Od 20261224000600_harden_public_api.sql anon nie czyta tabel, a strona pobierała te dane
-- zapytaniem REST do entity/entity_representation/krs_entry, więc profile wyświetlały się bez nich.
create or replace function public.web_company_details(krs text)
returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'rep', (select r.representation_rule from entity_representation r where r.entity_id = e.id limit 1),
    'entries', coalesce((select json_agg(json_build_object('entry_no', k.entry_no, 'entry_date', k.entry_date, 'court', k.court,
                                                           'case_signature', k.case_signature, 'summary', k.summary) order by k.entry_no desc)
                         from krs_entry k where k.entity_id = e.id), '[]'::json))
  from entity e
  where e.krs = lpad(regexp_replace(web_company_details.krs, '[^0-9]', '', 'g'), 10, '0')::bpchar
  limit 1;
$$;
revoke execute on function public.web_company_details(text) from public;
grant execute on function public.web_company_details(text) to anon, service_role;
