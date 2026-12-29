-- Kontrola wrażliwych danych w bazie: szuka numerów PESEL we wszystkich tabelach, także w polach dodanych później.
-- Zwraca tylko nazwę tabeli, kolumny i liczbę wierszy, nigdy samego numeru.
create or replace function etl.is_pesel(p text) returns boolean
language sql immutable strict parallel safe as $$
  select p ~ '^\d{11}$' and substr(p, 3, 2)::int % 20 between 1 and 12 and substr(p, 5, 2)::int between 1 and 31
    and (10 - (substr(p,1,1)::int + 3*substr(p,2,1)::int + 7*substr(p,3,1)::int + 9*substr(p,4,1)::int + substr(p,5,1)::int
      + 3*substr(p,6,1)::int + 7*substr(p,7,1)::int + 9*substr(p,8,1)::int + substr(p,9,1)::int + 3*substr(p,10,1)::int) % 10) % 10 = substr(p,11,1)::int
$$;
-- Granice: cyfry w środku dłuższego numeru, identyfikatora UUID albo skrótu to nie PESEL.
create or replace function etl.has_pesel(t text) returns boolean
language sql immutable strict parallel safe set search_path to 'public' as $$
  select t ~ '\d{11}' and exists (select 1 from regexp_matches(t, '(?<![0-9A-Za-z-])(\d{11})(?![0-9A-Za-z-])', 'g') m where etl.is_pesel(m[1]))
$$;

-- Duże tabele sprawdza na losowej próbce (za każdym razem innej), żeby nie obciążać dysku.
create or replace function etl.privacy_scan(sample_mb int default 60) returns table (place text, hits bigint, sampled boolean)
language plpgsql security definer set search_path to 'public' as $$
declare r record; c record; n bigint; pct numeric; src text;
begin
  for r in select k.oid, s.nspname, k.relname, pg_table_size(k.oid) / 1048576.0 as mb from pg_class k join pg_namespace s on s.oid = k.relnamespace
           where s.nspname in ('public', 'etl') and k.relkind = 'r' order by 2, 3 loop
    pct := case when r.mb > sample_mb then round(100.0 * sample_mb / r.mb, 3) end;
    src := format('%I.%I t', r.nspname, r.relname) || case when pct is null then '' else format(' tablesample system (%s) repeatable (%s)', pct, floor(random() * 1e6)) end;
    execute format('select count(*) from %s where t::text ~ ''\d{11}'' and etl.has_pesel(t::text)', src) into n;
    continue when n = 0;
    for c in select a.attname from pg_attribute a where a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped loop
      execute format('select count(*) from %s where etl.has_pesel(t.%I::text)', src, c.attname) into n;
      if n > 0 then place := format('%s.%s.%s', r.nspname, r.relname, c.attname); hits := n; sampled := pct is not null; return next; end if;
    end loop;
  end loop;
end $$;
revoke all on function etl.is_pesel(text), etl.has_pesel(text), etl.privacy_scan(int) from public;
grant execute on function etl.is_pesel(text), etl.has_pesel(text), etl.privacy_scan(int) to etl_worker;
