-- Statystyki „cała baza” i 16 województw liczone raz przy odświeżaniu danych strony (po przebiegu ETL)
-- i dołączane do web_meta jako 'segments': {"": …, "mazowieckie": …}. Strony nie liczą ich przy każdym wejściu.
-- Wycofanie: przywrócić refresh_web_meta z 20261222000100_web_per_request.sql.
create or replace function public.refresh_web_meta()
 returns timestamp with time zone
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  t timestamptz;
  segs jsonb;
begin
  perform public.refresh_web_entity();
  select jsonb_object_agg(k.woj, public.web_segments(jsonb_build_array(
           case when k.woj = '' then '{}'::jsonb else jsonb_build_object('woj', k.woj) end))::jsonb -> 0)
    into segs
    from (select '' as woj union select distinct w.woj from etl.web_entity w where w.woj <> '') k;
  insert into etl.web_meta_cache (id, built_at, data)
  values (1, now(), (public.web_meta_build()::jsonb || jsonb_build_object('segments', segs))::json)
  on conflict (id) do update set built_at = excluded.built_at, data = excluded.data
  returning built_at into t;
  return t;
end;
$function$;
