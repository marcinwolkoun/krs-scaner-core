-- Literówki w krótkich nazwach („aluet” → „alumet”): podobieństwo trigramów jest dla nich za małe,
-- a przypadkowe trafienie w środku innego słowa („valuetank”) blokowało szukanie podobnych.
create extension if not exists fuzzystrmatch with schema extensions;

-- Słowo różni się najwyżej jedną literą (dwiema od 8 liter) albo ma dwie sąsiednie litery zamienione miejscami.
create or replace function etl.typo_word(p_word text, p_typed text) returns boolean
language plpgsql immutable parallel safe set search_path to 'public', 'extensions' as $$
declare
  d int;
begin
  if abs(length(p_word) - length(p_typed)) > 2 then return false; end if;
  d := levenshtein_less_equal(p_word, p_typed, 2);
  return d <= case when length(p_typed) >= 8 then 2 else 1 end
    or (d = 2 and length(p_word) = length(p_typed)
        and array(select unnest(string_to_array(p_word, null)) order by 1) = array(select unnest(string_to_array(p_typed, null)) order by 1));
end $$;

-- Słownik wyrazów z nazw spółek i miast. Szukanie podobnych słów w nim trwa ok. 40 ms, w samych nazwach nawet kilka sekund.
create table if not exists etl.name_word (word text primary key, n int not null);

create or replace function etl.refresh_name_words() returns void
language sql set search_path to 'public' as $$
  insert into etl.name_word as t
  select x, count(*)::int from (
    select unnest(string_to_array(w.name_core, ' ')) from etl.web_entity w
    union all select unnest(string_to_array(w.city_norm, ' ')) from etl.web_entity w) s(x)
  where length(x) between 3 and 26 and x !~ '^[0-9]+$'
  group by x
  on conflict (word) do update set n = excluded.n where t.n <> excluded.n;
$$;

-- Spółki, w których dokładnie jedno ze słów zapytania ma literówkę, a pozostałe pasują do nazwy lub miasta.
create or replace function etl.typo_hits(p_core text[]) returns table(id uuid, r real)
language plpgsql stable set search_path to 'public', 'extensions' as $$
declare
  t text;
  k int;
  words text[];
  rest text;
begin
  foreach t in array p_core[1:4] loop
    continue when length(t) not between 4 and 24;
    k := case when length(t) >= 8 then 2 else 1 end;
    -- levenshtein_less_equal najpierw: typo_word jest w plpgsql, więc wołamy ją tylko dla podobnych słów
    words := array(
      select n.word from etl.name_word n
      where length(n.word) between length(t) - k and length(t) + k and n.word <> t
        and levenshtein_less_equal(n.word, t, 2) <= 2 and etl.typo_word(n.word, t)
      order by levenshtein(n.word, t), starts_with(n.word, left(t, 1)) desc, n.n desc limit 8);
    continue when cardinality(words) = 0;
    select string_agg(format('(w.name_n like %1$L or w.city_norm like %1$L)', '%' || x || '%'), ' and ') into rest from unnest(p_core) x where x <> t;
    -- słowo z literówką jest w nazwie; przy kilku słowach może być też nazwą miasta
    return query execute format($q$
      select w.id, (2.4 + similarity(w.name_core, c.q) + case when w.name_core = c.q then 0.5 else 0 end - 0.4 * (c.d - 1))::real
      from etl.web_entity w join lateral (select array_to_string(array_replace(%2$L::text[], %3$L, x), ' ') as q, levenshtein(x, %3$L) as d
                                          from unnest(%1$L::text[]) x where ' ' || w.name_n || ' ' like '%% ' || x || ' %%' limit 1) c on true
      where w.name_n like any(%4$L::text[]) and %5$s limit 300$q$,
      words, p_core, t, array(select '%' || x || '%' from unnest(words) x), coalesce(rest, 'true'));
    if rest is not null then
      return query execute format('select w.id, 1.5::real from etl.web_entity w where w.city_norm = any(%L::text[]) and %s limit 300', words, rest);
    end if;
  end loop;
end $$;
revoke all on etl.name_word from public;
revoke all on function etl.typo_word(text, text), etl.typo_hits(text[]), etl.refresh_name_words() from public;

do $do$
declare
  d text := pg_get_functiondef('public.web_text_hits(text)'::regprocedure);
  n text;
begin
  n := replace(d, $a$  if n > 0 or length(coreq) < 4 or core <@ stop then return; end if;
$a$, $b$  if length(coreq) < 4 or core <@ stop then return; end if;
  -- każde słowo zaczyna jakiś wyraz nazwy albo miasto: zapytanie jest dobre, literówek nie szukamy
  if n > 0 then
    execute format('select exists (select 1 from etl.web_entity w where %s)',
      (select string_agg(format('(w.name_n like %L or w.name_n like %L)', t || '%', '% ' || t || '%'), ' and ') from unnest(core) t)) into good;
    if not good and cardinality(core) >= 2 then
      execute format('select exists (select 1 from etl.web_entity w where (%s) and %s)', name_any,
        (select string_agg(format('(w.name_n like %1$L or w.name_n like %2$L or w.city_norm like %1$L)', t || '%', '% ' || t || '%'), ' and ') from unnest(core) t)) into good;
    end if;
    if good then return; end if;
  end if;
  return query select h.id, h.r from etl.typo_hits(core) h;
  get diagnostics m = row_count;
  if n > 0 or m > 0 then return; end if;
$b$);
  if n = d then raise exception 'web_text_hits: nie znaleziono miejsca na literówki'; end if;
  d := n;
  n := replace(d, E'  n bigint;\nbegin', E'  n bigint;\n  m bigint;\n  good boolean;\nbegin');
  if n = d then raise exception 'web_text_hits: nie znaleziono deklaracji'; end if;
  execute n;
end $do$;

do $do$
declare
  d text := pg_get_functiondef('public.refresh_web_meta'::regproc);
  n text;
begin
  n := replace(d, 'perform etl.refresh_sitemap_pages();', E'perform etl.refresh_sitemap_pages();\n  perform etl.refresh_name_words();');
  if n = d then raise exception 'refresh_web_meta: nie znaleziono refresh_sitemap_pages'; end if;
  execute n;
end $do$;
select etl.refresh_name_words();
