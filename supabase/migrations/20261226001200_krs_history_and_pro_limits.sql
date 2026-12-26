-- 1) Skrót historii spółki z odpisu pełnego (OdpisPelny): dawne nazwy, adresy, kapitał, byli wspólnicy-spółki
--    i ostatnie złożone sprawozdanie. Jeden wiersz na spółkę; pełną treść wpisów strona pobiera na żądanie z API KRS.
--    Danych osób fizycznych tu nie ma (worker przenosi tylko podmioty z nazwą).
create table if not exists etl.krs_history (
  entity_id uuid primary key references public.entity (id) on delete cascade,
  entry_no int not null,             -- numer ostatniego wpisu w odpisie; gdy spółka ma nowszy, pobieramy ponownie
  as_of date,
  entries int not null,
  last_fs_period date,               -- koniec okresu ostatniego złożonego sprawozdania
  last_fs_entry date,                -- data wpisu tej wzmianki
  data jsonb not null default '{}',  -- {names, addresses, capital}: [[wartość, od, do|null], …], tylko gdy było więcej niż jedna
  fetched_at timestamptz not null default now()
);
-- dawne nazwy trafiają do istniejącej public.entity_name_history (indeks trigramowy już ma);
-- fakty z przeszłości się nie zmieniają, więc ponowne pobranie tylko uzupełnia datę końca
create unique index if not exists entity_name_history_key on public.entity_name_history (entity_id, md5(name), coalesce(valid_from, '-infinity'));
create table if not exists etl.former_holder (  -- spółki-wspólnicy, którzy już nie są wspólnikami
  entity_id uuid not null references public.entity (id) on delete cascade,
  holder_krs text not null,
  holder_name text not null,
  shares text,
  valid_from date,
  valid_to date
);
create unique index if not exists former_holder_key on etl.former_holder (entity_id, holder_krs, coalesce(valid_from, '-infinity'));
create index if not exists former_holder_krs on etl.former_holder (holder_krs);
alter table etl.krs_history enable row level security;
alter table etl.former_holder enable row level security;

-- Zapis paczki: [{krs, entry_no, as_of, entries, fs_period, fs_entry, data, names:[[nazwa,od,do]], holders:[[krs,nazwa,udziały,od,do]]}]
create or replace function etl.save_krs_history(p jsonb)
returns int
language plpgsql security definer
set search_path to 'public'
as $function$
declare
  x jsonb;
  eid uuid;
  n int := 0;
begin
  for x in select * from jsonb_array_elements(p) loop
    select id into eid from entity where krs = (x->>'krs')::bpchar;
    continue when eid is null;
    insert into etl.krs_history as h (entity_id, entry_no, as_of, entries, last_fs_period, last_fs_entry, data)
    values (eid, (x->>'entry_no')::int, (x->>'as_of')::date, (x->>'entries')::int, (x->>'fs_period')::date, (x->>'fs_entry')::date, coalesce(x->'data', '{}'))
    on conflict (entity_id) do update set entry_no = excluded.entry_no, as_of = excluded.as_of, entries = excluded.entries,
      last_fs_period = excluded.last_fs_period, last_fs_entry = excluded.last_fs_entry, data = excluded.data, fetched_at = now();
    insert into entity_name_history (entity_id, name, valid_from, valid_to)
      select eid, v->>0, (v->>1)::date, max((v->>2)::date)
      from jsonb_array_elements(coalesce(x->'names', '[]')) v group by v->>0, (v->>1)::date
      on conflict (entity_id, md5(name), coalesce(valid_from, '-infinity')) do update set valid_to = excluded.valid_to;
    insert into etl.former_holder (entity_id, holder_krs, holder_name, shares, valid_from, valid_to)
      select eid, v->>0, max(v->>1), max(v->>2), (v->>3)::date, max((v->>4)::date)
      from jsonb_array_elements(coalesce(x->'holders', '[]')) v group by v->>0, (v->>3)::date
      on conflict (entity_id, holder_krs, coalesce(valid_from, '-infinity')) do update set valid_to = excluded.valid_to, shares = excluded.shares;
    n := n + 1;
  end loop;
  return n;
end;
$function$;

-- Numery, dla których API nie oddało odpisu pełnego: próbujemy znowu dopiero po przerwie.
create table if not exists etl.krs_history_skip (krs text primary key, until timestamptz not null, reason text);
alter table etl.krs_history_skip enable row level security;

-- Spółki do pobrania: bez skrótu albo z nowszym wpisem niż w skrócie.
create or replace function etl.krs_history_todo(lim int)
returns setof text
language sql stable security definer
set search_path to 'public'
as $function$
  select e.krs::text
  from entity e
  left join etl.krs_history h on h.entity_id = e.id
  where e.krs is not null and e.status <> 'deregistered'
    and (h.entity_id is null
         or h.entry_no < (select max(k.entry_no) from krs_entry k where k.entity_id = e.id))
    and not exists (select 1 from etl.krs_history_skip s where s.krs = e.krs::text and s.until > now())
  limit lim;
$function$;

revoke all on function etl.save_krs_history(jsonb), etl.krs_history_todo(int) from public;
grant execute on function etl.save_krs_history(jsonb), etl.krs_history_todo(int) to etl_worker;
grant select, insert, update on etl.krs_history_skip to etl_worker;

-- 2) Strona: podmioty o podanej dawnej nazwie (dzisiejsza nazwa inna).
create or replace function public.web_former_names(q text, lim int default 6)
returns json
language plpgsql stable security definer
set search_path to 'public'
as $function$
declare
  words text[] := array(select w from unnest(string_to_array(trim(public.normalize_text(left(q, 100))), ' ')) w where length(w) >= 3 limit 6);
  cond text := '';
  w text;
  r json;
begin
  if coalesce(array_length(words, 1), 0) = 0 then return '[]'::json; end if;
  foreach w in array words loop
    cond := cond || format(' and f.name_norm like %L', '%' || replace(replace(replace(w, '\', '\\'), '%', '\%'), '_', '\_') || '%');
  end loop;
  execute format($q$
    select coalesce(json_agg(json_build_array(krs, name, slug, city, former, valid_to)), '[]'::json) from (
      select * from (
        select distinct on (e.id) e.krs, e.name, e.slug, e.city, f.name as former, f.valid_to
        from entity_name_history f join entity e on e.id = f.entity_id
        where true %s and not (%s)
        order by e.id, f.valid_to desc nulls last
        limit 200) d
      order by length(former), valid_to desc nulls last limit %s) x $q$,
    cond,
    -- dzisiejsza nazwa też pasuje: spółka jest już w zwykłych wynikach
    (select string_agg(format('public.normalize_text(e.name) like %L', '%' || replace(replace(replace(v, '\', '\\'), '%', '\%'), '_', '\_') || '%'), ' and ') from unnest(words) v),
    least(greatest(lim, 1), 50)) into r;
  return r;
end;
$function$;

-- 3) Strona: dawne powiązania spółki: z których spółek wyszła (out) i jakie spółki-wspólnicy wyszły z niej (in).
create or replace function public.web_former_links(p_krs text)
returns json
language sql stable security definer
set search_path to 'public'
as $function$
  select json_build_object(
    'known', exists (select 1 from etl.krs_history h join entity e on e.id = h.entity_id where e.krs = lpad(p_krs, 10, '0')::bpchar),
    'out', (select coalesce(json_agg(json_build_array(krs, name, slug, status, shares, valid_from, valid_to) order by valid_to desc nulls last), '[]'::json) from (
              select e.krs, e.name, e.slug, e.status, f.shares, f.valid_from, f.valid_to
              from etl.former_holder f join entity e on e.id = f.entity_id
              where f.holder_krs = lpad(p_krs, 10, '0') order by f.valid_to desc nulls last limit 100) x),
    'in', (select coalesce(json_agg(json_build_array(holder_krs, holder_name, slug, status, shares, valid_from, valid_to) order by valid_to desc nulls last), '[]'::json) from (
              select f.holder_krs, coalesce(h.name, f.holder_name) as holder_name, h.slug, h.status, f.shares, f.valid_from, f.valid_to
              from entity e join etl.former_holder f on f.entity_id = e.id left join entity h on h.krs = f.holder_krs::bpchar
              where e.krs = lpad(p_krs, 10, '0')::bpchar order by f.valid_to desc nulls last limit 100) x));
$function$;
revoke all on function public.web_former_names(text, int), public.web_former_links(text) from public;
grant execute on function public.web_former_names(text, int), public.web_former_links(text) to anon, authenticated, service_role;

-- 4) Serwer Micro (1 GB pamięci) zamiast darmowego: sortowania i złączenia strony w pamięci zamiast w plikach na dysku,
--    a zapytanie strony ma 5 s zamiast 3 s (i tak ponawiamy je raz). Wycofanie: alter role … reset …
alter role anon set work_mem = '16MB';
alter role anon set statement_timeout = '5s';
alter function public.refresh_web_meta() set work_mem = '64MB';
