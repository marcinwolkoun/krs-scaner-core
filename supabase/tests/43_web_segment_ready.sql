-- Gotowe statystyki dają to samo co liczone na żądanie, a inne zestawy filtrów nadal liczą się na żądanie.
begin;
create temp table t as select p, public.web_segments(jsonb_build_array(p))::jsonb as before from (
  select jsonb_build_object('woj', woj, 'city', city) p from etl.web_entity where city <> '' and woj <> '' group by 1
  union all select jsonb_build_object('pkd', left(primary_code, 2)) from etl.web_entity where primary_code is not null group by 1) x;
select etl.refresh_segments(1000, 1) > 0 as ok;
do $$
begin
  if exists (select 1 from t where public.web_segments(jsonb_build_array(p))::jsonb <> before) then raise exception 'gotowe statystyki różnią się od liczonych'; end if;
  if exists (select 1 from t where etl.segment_key(p) is null or not exists (select 1 from etl.web_segment_ready r where r.key = etl.segment_key(p))) then raise exception 'brak gotowych'; end if;
  if etl.segment_key('{"pkd":"47","woj":"opolskie"}') is not null or etl.segment_key('{"pkd":"47,46"}') is not null or etl.segment_key('{}') is not null then raise exception 'klucz dla złych filtrów'; end if;
  if (public.web_segments('[{"pkd":"41","status":["active"]},{}]')::jsonb -> 1 ->> 'n')::int <> (select count(*) from etl.web_entity) then raise exception 'kolejność'; end if;
end $$;
rollback;
