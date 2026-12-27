-- Ok. 22 tys. starszych spółek nie wskazało w KRS przeważającej działalności (lista przeważającej jest w odpisie pusta).
-- Dotąd za główną uchodził pierwszy kod alfabetycznie, co dawało przypadkową branżę. Teraz główny kod jest tylko wtedy,
-- gdy podaje go KRS; pozostałe spółki nie mają branży w statystykach i filtrze.
do $do$
declare d text := pg_get_functiondef('public.web_primary_pkd()'::regprocedure);
begin
  if position('and ep.is_primary' in d) = 0 then
    execute replace(d, 'where ep.valid_to is null', 'where ep.valid_to is null and ep.is_primary');
  end if;
end;
$do$;

-- Zapis sprzed 26.12 gubił znacznik, gdy ten sam kod był też na liście pozostałej działalności (550 spółek).
update public.entity_pkd ep set is_primary = true
from public.entity e
where e.id = ep.entity_id and ep.pkd_id = e.primary_pkd_id and ep.valid_to is null and not ep.is_primary
  and not exists (select 1 from public.entity_pkd p where p.entity_id = e.id and p.is_primary and p.valid_to is null)
  and (select count(*) from public.entity_pkd q where q.entity_id = e.id and q.pkd_id = e.primary_pkd_id and q.valid_to is null) = 1;
