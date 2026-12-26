-- Wyszukiwanie po pełnym numerze: najpierw dokładne trafienie z indeksów (krs, nip, regon).
-- Wycofanie: przywrócić web_text_hits z 20261225000600_web_search_exact_rank.sql.
create or replace function public.web_text_hits(q text)
 returns table(id uuid, r real)
 language plpgsql
 security definer
 set search_path to 'public', 'extensions'
as $function$
declare
  raw text := btrim(coalesce(q, ''));
  numraw text := regexp_replace(raw, '^(krs|nip|regon|pl)[\s:.#-]*', '', 'i');
  digits text := regexp_replace(numraw, '[^0-9]', '', 'g');
  numq boolean := length(digits) >= 3 and numraw ~ '^(pl)?[0-9\s./-]+$';
  nq text := btrim(regexp_replace(coalesce(public.normalize_text(raw), ''), '\s+', ' ', 'g'));
  stop text[] := array['sp','spolka','spolki','z','o','oo','zoo','s','a','sa','k','sk','spk','ska','j','sj','spj','sc','p','pa',
                       'ograniczona','odpowiedzialnoscia','akcyjna','komandytowa','komandytowo','jawna','cywilna','partnerska'];
  -- forma prawna i dopiski na końcu nazwy podmiotu (do porównania rdzenia nazwy)
  tail text := '( (sp|spolka|spolki|z|o|oo|zoo|s|a|sa|k|sk|spk|ska|j|sj|spj|sc|p|pa|ograniczona|odpowiedzialnoscia|akcyjna|komandytowa|komandytowo|jawna|cywilna|partnerska|w|likwidacji|upadlosci|organizacji))+$';
  nn text := $x$regexp_replace(btrim(e.name_norm), '\s+', ' ', 'g')$x$;
  core text[];
  coreq text;
  name_all text;
  name_any text;
  mixed text;
  words text;
  fuzzy text;
  bonus text;
  sql text;
  n bigint;
begin
  if numq then
    -- Pełny numer (NIP/KRS 10 cyfr, REGON 9 lub 14): dokładne trafienie z indeksów unikalnych.
    -- Bez tego LIKE '%…%' czyta całą tabelę i na zimno przekracza limit 3 s roli anon.
    if length(digits) in (9, 10, 14) then
      return query
        select e.id, 3::real from entity e
        where (length(digits) <= 10 and e.krs = lpad(digits, 10, '0')) or e.nip = digits or e.regon = digits;
      if found then return; end if;
    end if;
    return query
      select e.id, (case when ltrim(e.krs, '0') = ltrim(digits, '0') or e.nip = digits or e.regon = digits then 3
                         when ltrim(e.krs, '0') like ltrim(digits, '0') || '%' or e.nip like digits || '%' or e.regon like digits || '%' then 2
                         else 1 end)::real
      from entity e
      where e.krs like '%' || digits || '%' or e.nip like '%' || digits || '%' or e.regon like digits || '%';
    return;
  end if;
  if nq = '' then return; end if;

  core := array(select t from unnest(string_to_array(nq, ' ')) t where t <> '' and not t = any(stop));
  if cardinality(core) = 0 then core := array(select t from unnest(string_to_array(nq, ' ')) t where t <> ''); end if;
  coreq := array_to_string(core, ' ');

  select string_agg(format('e.name_norm like %L', '%' || t || '%'), ' and '),
         string_agg(format('e.name_norm like %L', '%' || t || '%'), ' or '),
         string_agg(format('(e.name_norm like %L or w.city_norm like %L)', '%' || t || '%', '%' || t || '%'), ' and '),
         -- 0,3 za słowo od początku wyrazu, +0,2 gdy to całe słowo
         string_agg(format('case when (%1$L || %3$s || %1$L) like %2$L then 0.5 when (%1$L || %3$s) like %4$L then 0.3 else 0 end',
                           ' ', '% ' || t || ' %', nn, '% ' || t || '%'), ' + '),
         string_agg(format('word_similarity(%L, e.name_norm)', t), ' + ')
    into name_all, name_any, mixed, words, fuzzy
    from unnest(core) t;

  -- identyczny rdzeń nazwy (bez formy prawnej): +2; nazwa zaczyna się od zapytania: +1
  bonus := format('case when regexp_replace(%1$s, %2$L, %4$L) = %3$L then 2 else 0 end + case when %1$s like %5$L then 1 else 0 end',
                  nn, tail, coreq, '', coreq || '%');

  sql := format($q$
    select e.id, (2 + %4$s + %5$s + similarity(e.name_norm, %2$L))::real
    from entity e where %3$s
    union all
    select w.id, 0.5::real from etl.web_entity w where w.city_norm like %1$L$q$,
    coreq || '%', coreq, name_all, bonus, words);
  if cardinality(core) >= 2 then
    sql := sql || format($q$
      union all
      select e.id, (1 + %3$s + similarity(e.name_norm, %4$L))::real
      from entity e join etl.web_entity w on w.id = e.id
      where (%1$s) and %2$s$q$, name_any, mixed, words, coreq);
  end if;

  return query execute sql;
  get diagnostics n = row_count;
  if n > 0 or length(coreq) < 4 then return; end if;

  perform set_config('pg_trgm.word_similarity_threshold', '0.45', true);
  return query execute format($q$
    select e.id, ((%2$s) / %3$s)::real from entity e where %1$L <%% e.name_norm$q$,
    coreq, fuzzy, cardinality(core));
end;
$function$;

revoke all on function public.web_text_hits(text) from public, anon, authenticated;
