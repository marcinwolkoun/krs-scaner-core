-- =====================================================================
-- KRS Scaner :: koniec pełnej migawki (web_snapshot v1)
-- Strona korzysta już z web_meta() i zapytań na żądanie
-- (20261222000100_web_per_request.sql). Workflow ETL dalej woła
-- refresh_web_snapshot(), więc ta nazwa zostaje i odświeża web_meta.
-- Usunięcie pamięci podręcznej v1 zwalnia ~7 MB w bazie.
-- =====================================================================

create or replace function public.refresh_web_snapshot()
returns timestamptz
language sql volatile security definer set search_path = public as $$
  select public.refresh_web_meta();
$$;
revoke execute on function public.refresh_web_snapshot() from public, anon, authenticated;
grant execute on function public.refresh_web_snapshot() to etl_worker, service_role;

drop function if exists public.web_snapshot();
drop function if exists public.web_snapshot_build();
drop table if exists etl.web_snapshot_cache;
