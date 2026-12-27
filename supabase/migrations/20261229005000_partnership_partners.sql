-- Wspólnicy spółek jawnych, komandytowych, partnerskich i komandytowo-akcyjnych. API KRS podaje ich w polu
-- „wspolnicyPartnerzy”, którego mapper nie czytał, więc żadna z tych spółek nie miała w bazie wspólników,
-- a prosta spółka akcyjna nie miała kapitału (kapitalPSA). Odczyt poprawia worker; tu ponowne pobranie odpisów.
-- Przy okazji: ponowny zapis podmiotu aktualizuje też walutę kapitału, a nazwy tracą podwójne spacje i końce wierszy.
-- Wycofanie: niepotrzebne (dane wracają z KRS).
do $$
declare d text := pg_get_functiondef('etl.load_krs_extract(jsonb)'::regprocedure); n text;
begin
  if position('capital_currency = excluded.capital_currency' in d) = 0 then
    n := replace(d, 'share_capital = excluded.share_capital, share_capital_paid', 'share_capital = excluded.share_capital, capital_currency = excluded.capital_currency, share_capital_paid');
    if n = d then raise exception 'load_krs_extract: brak miejsca na walutę kapitału'; end if;
    execute n;
  end if;
end $$;

update public.entity set name = btrim(regexp_replace(name, '\s+', ' ', 'g')) where name ~ '\s\s|[\n\r\t]';

update etl.krs_queue q set done_at = null, next_due_at = now(), priority = 2, reason = 'wspólnicy spółek osobowych'
from public.entity e
where e.krs = q.krs and e.legal_form in ('sp_k', 'sp_j', 'sp_p', 'ska', 'psa') and q.done_at is not null;
