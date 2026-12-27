-- Sprawdzanie nazwy dla nowej spółki (/sprawdz-nazwe): takie same, podobne i dawne nazwy w bazie.
-- Porównujemy rdzeń nazwy, czyli nazwę bez formy prawnej i polskich znaków (etl.web_entity.name_core).

-- „Euro Bud” i „Eurobud” to dla porównania ta sama nazwa, więc szukamy rdzenia bez spacji
create index if not exists web_entity_core_compact on etl.web_entity (replace(name_core, ' ', ''));

-- Nazwa bez formy prawnej na końcu. name_core gubi też pojedyncze litery („A&B Invest” = „b invest”),
-- dlatego za taką samą nazwę uznajemy dopiero zgodność tego zapisu.
create or replace function etl.name_bare(n text) returns text
language sql immutable parallel safe as $$
  select replace(regexp_replace(' ' || btrim(regexp_replace(n, '[^a-z0-9]+', ' ', 'g')),
    '( (prosta )?spolka (z ograniczona odpowiedzialnoscia|z o ?o|akcyjna|komandytowo akcyjna|komandytowa|jawna|partnerska|cywilna)| sp z ?o ?o| s ?p ?j| sp j| s ?k ?a| sp k| s ?a| p ?s ?a| s ?c)( (spolka|sp) .*| w (likwidacji|upadlosci|restrukturyzacji).*)?$',
    ''), ' ', '')
$$;

create or replace function public.web_name_check(q text, lim int default 20)
returns json
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $function$
declare
  bare_q text := etl.name_bare(coalesce(public.normalize_text(left(coalesce(q, ''), 150)), ''));
  nq text := btrim(regexp_replace(coalesce(public.normalize_text(left(coalesce(q, ''), 150)), ''), '[^a-z0-9]+', ' ', 'g'));
  stop text[] := array['sp','spolka','spolki','z','o','oo','zoo','s','a','sa','k','sk','spk','ska','j','sj','spj','sc','p','pa',
                       'ograniczona','odpowiedzialnoscia','akcyjna','komandytowa','komandytowo','jawna','cywilna','partnerska'];
  core text[] := array(select t from unnest(string_to_array(regexp_replace(nq, ' (prosta spolka akcyjna|p ?s ?a)$', ''), ' ')) with ordinality u(t, i) where t <> '' and not t = any(stop) order by i);
  coreq text := array_to_string(core, ' ');
  compact text := array_to_string(core, '');
  cap constant int := 500;
  l int := least(greatest(coalesce(lim, 20), 1), 50);
  whole text;
  like_ids uuid[];
  same_ids uuid[]; near_ids uuid[]; part_ids uuid[];
  former json; words json;
begin
  if length(compact) < 2 or cardinality(core) > 12 then
    return json_build_object('core', coreq, 'cap', cap, 'same', '[]'::json, 'near', '[]'::json, 'part', '[]'::json,
                             'sameTotal', 0, 'nearTotal', 0, 'partTotal', 0, 'former', '[]'::json, 'words', '[]'::json);
  end if;

  select coalesce(array_agg(x.id order by x.act desc, x.registered_at nulls last) filter (where x.bare = bare_q), '{}'),
         coalesce(array_agg(x.id order by x.act desc, x.registered_at nulls last) filter (where x.bare <> bare_q), '{}')
    into same_ids, like_ids from (
    select w.id, (w.status = 'active') as act, w.registered_at, etl.name_bare(w.name_n) as bare from etl.web_entity w
    where replace(w.name_core, ' ', '') in (compact, compact || 'prosta') limit cap) x;

  -- podobne: jedna, dwie litery różnicy albo inna końcówka; krótsze niż 4 znaki dałyby same przypadki
  if length(compact) >= 4 then
    perform set_config('pg_trgm.word_similarity_threshold', '0.6', true);
    execute format($q$
      select coalesce(array_agg(id order by s desc, act desc), '{}') from (
        select w.id, similarity(w.name_core, %1$L) as s, (w.status = 'active') as act
        from etl.web_entity w
        where %1$L <%% w.name_n and similarity(w.name_core, %1$L) >= 0.5 and not w.id = any(%2$L::uuid[])
        order by 2 desc, 3 desc limit %3$s) x $q$, coreq, same_ids || like_ids, cap) into near_ids;
  else
    near_ids := '{}';
  end if;
  near_ids := like_ids || near_ids;

  -- wszystkie słowa zapytania w nazwie jako całe wyrazy
  select string_agg(format('w.name_n like %L and (%L || w.name_n || %L) like %L', '%' || t || '%', ' ', ' ', '% ' || t || ' %'), ' and ')
    into whole from unnest(core) t;
  execute format($q$
    select coalesce(array_agg(id), '{}') from (
      select w.id from etl.web_entity w where %s and not w.id = any(%L::uuid[]) limit %s) x $q$, whole, same_ids || near_ids, cap) into part_ids;

  select coalesce(json_agg(json_build_array(f.krs, f.name, f.slug, f.city, f.former, f.valid_to) order by f.valid_to desc nulls last), '[]'::json) into former from (
    select distinct on (e.id) e.krs, e.name, e.slug, e.city, h.name as former, h.valid_to
    from entity_name_history h join entity e on e.id = h.entity_id
    where h.name_norm like '%' || core[1] || '%'
      and etl.name_bare(h.name_norm) = bare_q
      and not e.id = any(same_ids)
    order by e.id, h.valid_to desc nulls last limit l) f;

  -- ile nazw zawiera każde ze słów: „transport” nie wyróżnia firmy, „sofrito” tak
  select coalesce(json_agg(json_build_array(t, (
      select count(*) from (select 1 from etl.web_entity w
        where w.name_n like '%' || t || '%' and (' ' || w.name_n || ' ') like '% ' || t || ' %' limit cap) c)) order by i), '[]'::json)
    into words from unnest(core) with ordinality u(t, i) where length(t) >= 3;

  return json_build_object('core', coreq, 'cap', cap,
    'sameTotal', cardinality(same_ids), 'nearTotal', cardinality(near_ids), 'partTotal', cardinality(part_ids),
    'same', etl.name_check_rows(same_ids, l), 'near', etl.name_check_rows(near_ids, l), 'part', etl.name_check_rows(part_ids, l),
    'former', former, 'words', words);
end;
$function$;

create or replace function etl.name_check_rows(ids uuid[], l int) returns json
language sql stable set search_path to 'public' as $$
  select coalesce(json_agg(json_build_array(e.krs, e.name, e.slug, w.city, w.status, w.primary_code, w.registered_at) order by u.i), '[]'::json)
  from unnest(ids[1:l]) with ordinality u(id, i) join etl.web_entity w on w.id = u.id join entity e on e.id = u.id
$$;

revoke all on function etl.name_bare(text) from public;
revoke all on function etl.name_check_rows(uuid[], int) from public;
revoke all on function public.web_name_check(text, int) from public;
grant execute on function public.web_name_check(text, int) to anon, authenticated, service_role;
