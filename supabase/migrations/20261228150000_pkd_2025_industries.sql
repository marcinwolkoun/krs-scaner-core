-- Branże dla spółek z kodami PKD 2025.
--
-- Strona dzieli spółki na branże według PKD 2007. Do tej pory spółka, która ma w KRS tylko kody
-- PKD 2025, nie należała do żadnej branży, więc brakowało jej w filtrach, zestawieniach i raportach.
-- Tabela mówi, której podklasie PKD 2007 odpowiada dana podklasa PKD 2025. Są w niej tylko kody,
-- które zmieniły numer albo znaczenie; pozostałe mają w obu wersjach ten sam numer.
-- Gdy kod z 2025 r. łączy kilka dawnych podklas, wskazana jest najbliższa albo „pozostała”.
-- Profil spółki nadal pokazuje kod wpisany w KRS.

create table if not exists etl.pkd_2025_map (
  code25 text primary key,
  code07 text not null
);
comment on table etl.pkd_2025_map is 'Podklasa PKD 2025 -> odpowiadająca jej podklasa PKD 2007 (tylko kody, które zmieniły numer lub znaczenie).';
alter table etl.pkd_2025_map enable row level security;
revoke all on etl.pkd_2025_map from public, anon, authenticated;

insert into etl.pkd_2025_map (code25, code07)
select c, v.code07
from (values
    ('01.49.Z', '01.48.Z'),
    ('03.11.Z', '03.30.Z'),
    ('10.89.Z', '10.89.A 10.89.B 10.89.C 10.89.D'),
    ('13.10.D', '13.10.Z'),
    ('13.20.D', '13.20.Z'),
    ('14.11.Z', '14.24.Z'),
    ('14.12.Z', '14.23.Z'),
    ('14.13.Z', '14.21.Z'),
    ('14.14.Z', '14.22.Z'),
    ('14.19.Z', '14.29.Z'),
    ('14.39.Z', '14.10.Z'),
    ('16.10.Z', '16.11.Z 16.12.Z'),
    ('16.23.Z', '16.25.Z'),
    ('16.29.Z', '16.26.Z 16.27.Z 16.28.Z'),
    ('17.29.Z', '17.25.Z'),
    ('20.20.Z', '20.20.A 20.20.B 20.20.C'),
    ('20.59.Z', '20.51.Z'),
    ('22.19.Z', '22.12.Z'),
    ('22.23.Z', '22.24.Z'),
    ('22.29.Z', '22.25.Z 22.26.Z'),
    ('23.19.Z', '23.15.Z'),
    ('23.49.Z', '23.45.Z'),
    ('23.69.Z', '23.66.Z'),
    ('23.70.Z', '23.70.A 23.70.B'),
    ('25.29.Z', '25.22.Z'),
    ('25.40.Z', '25.30.Z'),
    ('25.50.Z', '25.40.Z'),
    ('25.61.Z', '25.51.Z 25.52.Z'),
    ('25.62.Z', '25.53.Z'),
    ('25.71.Z', '25.61.Z'),
    ('25.72.Z', '25.62.Z'),
    ('25.73.Z', '25.63.Z'),
    ('28.49.Z', '28.42.Z'),
    ('28.99.Z', '28.97.Z'),
    ('30.11.Z', '30.13.Z'),
    ('30.30.Z', '30.31.Z 30.32.Z'),
    ('31.09.Z', '31.00.Z'),
    ('32.50.Z', '32.50.A 32.50.B'),
    ('33.17.Z', '33.18.Z'),
    ('35.11.Z', '35.12.A 35.12.B 35.12.C 35.12.D 35.12.E 35.12.F 35.16.Z'),
    ('35.12.Z', '35.13.Z'),
    ('35.13.Z', '35.14.Z'),
    ('35.14.Z', '35.15.Z 35.40.Z'),
    ('38.21.Z', '38.22.Z 38.31.Z 38.32.Z 38.33.Z'),
    ('38.32.Z', '38.21.Z 38.23.Z'),
    ('41.10.Z', '68.12.A 68.12.B 68.12.C'),
    ('41.20.Z', '41.00.A 41.00.B'),
    ('43.29.Z', '43.23.Z 43.24.Z'),
    ('43.39.Z', '43.35.Z'),
    ('43.91.Z', '43.41.Z'),
    ('43.99.Z', '43.42.Z 43.50.Z 43.60.Z 43.91.Z'),
    ('45.11.Z', '46.71.Z 47.81.Z'),
    ('45.20.Z', '95.31.A 95.31.B 95.31.C'),
    ('45.31.Z', '46.72.Z'),
    ('45.32.Z', '47.82.Z'),
    ('45.40.Z', '46.73.Z 47.83.Z 95.32.Z'),
    ('46.11.Z', '46.11.A 46.11.B'),
    ('46.21.Z', '46.21.A 46.21.B'),
    ('46.51.Z', '46.50.Z'),
    ('46.69.Z', '46.64.Z'),
    ('46.71.Z', '46.81.Z'),
    ('46.72.Z', '46.82.Z'),
    ('46.73.Z', '46.83.Z'),
    ('46.74.Z', '46.84.Z'),
    ('46.75.Z', '46.85.A 46.85.B'),
    ('46.76.Z', '46.86.Z 46.89.Z'),
    ('46.77.Z', '46.87.Z'),
    ('47.19.Z', '47.12.Z'),
    ('47.29.Z', '47.27.Z'),
    ('47.41.Z', '47.40.Z'),
    ('47.59.Z', '47.55.Z 47.69.A'),
    ('47.64.Z', '47.63.Z'),
    ('47.65.Z', '47.64.Z'),
    ('47.76.Z', '47.76.A 47.76.B'),
    ('47.78.Z', '47.69.B 47.69.C'),
    ('47.79.Z', '47.79.A 47.79.B 47.79.C'),
    ('47.99.Z', '47.92.Z'),
    ('49.10.Z', '49.11.Z'),
    ('49.31.Z', '49.12.Z'),
    ('49.32.Z', '49.33.Z'),
    ('49.39.Z', '49.32.Z 49.34.Z'),
    ('52.10.A', '35.24.Z'),
    ('52.10.B', '52.10.A'),
    ('52.21.Z', '52.21.A 52.21.B'),
    ('52.29.C', '52.25.Z 52.26.Z 52.31.Z 52.32.Z'),
    ('53.20.Z', '53.30.Z'),
    ('56.10.A', '56.11.Z'),
    ('56.10.B', '56.12.Z'),
    ('56.29.Z', '56.22.Z 56.40.Z'),
    ('58.13.Z', '58.12.Z'),
    ('58.14.Z', '58.13.Z'),
    ('61.10.Z', '61.10.B'),
    ('61.90.Z', '61.10.A 61.20.Z 61.90.A 61.90.B'),
    ('62.01.Z', '62.10.A 62.10.B'),
    ('62.02.Z', '62.20.A 62.20.B'),
    ('62.09.Z', '62.90.Z'),
    ('63.11.Z', '63.10.A 63.10.B 63.10.C 63.10.D'),
    ('63.12.Z', '60.39.Z 63.91.Z'),
    ('63.91.Z', '60.31.Z'),
    ('63.99.Z', '63.92.Z'),
    ('64.20.Z', '64.21.Z'),
    ('64.30.Z', '64.31.Z 64.32.Z'),
    ('64.92.Z', '64.92.A 64.92.B'),
    ('64.99.Z', '64.22.Z 82.99.A'),
    ('68.10.Z', '68.11.Z'),
    ('68.31.Z', '68.32.A'),
    ('68.32.Z', '68.32.B 68.32.C'),
    ('69.20.Z', '69.20.A 69.20.B 69.20.C'),
    ('70.10.Z', '70.10.A 70.10.B'),
    ('70.21.Z', '73.30.A 73.30.B'),
    ('70.22.Z', '70.20.Z'),
    ('71.12.Z', '71.12.A 71.12.B'),
    ('71.20.B', '71.20.C'),
    ('72.19.Z', '72.10.Z'),
    ('73.12.D', '73.12.Z'),
    ('74.10.Z', '74.11.Z 74.12.Z 74.13.Z 74.14.Z'),
    ('74.90.Z', '74.91.Z 74.99.Z'),
    ('77.11.Z', '77.51.Z'),
    ('77.29.Z', '77.22.Z'),
    ('77.39.Z', '77.52.Z'),
    ('77.40.Z', '77.40.A 77.40.B'),
    ('79.11.A', '79.11.Z'),
    ('79.90.C', '55.40.Z 79.90.Z'),
    ('80.10.Z', '80.01.Z'),
    ('80.20.Z', '80.09.Z'),
    ('81.22.Z', '81.22.A 81.22.B'),
    ('81.29.Z', '81.23.A 81.23.B'),
    ('82.11.Z', '82.10.Z'),
    ('82.99.Z', '82.40.Z 82.99.B'),
    ('85.31.B', '85.31.Z'),
    ('85.32.C', '85.32.D'),
    ('85.32.D', '85.32.C'),
    ('85.41.A', '85.33.A'),
    ('85.41.B', '85.33.B'),
    ('85.41.C', '85.59.C'),
    ('85.42.Z', '85.40.Z'),
    ('85.59.B', '85.59.D'),
    ('85.60.Z', '85.61.Z 85.69.Z'),
    ('86.90.A', '86.95.Z'),
    ('86.90.B', '86.92.Z'),
    ('86.90.C', '86.94.Z'),
    ('86.90.D', '86.96.Z'),
    ('86.90.E', '86.91.A 86.91.B 86.93.Z 86.97.Z 86.99.A 86.99.B 86.99.C 86.99.D'),
    ('87.90.Z', '87.91.Z 87.99.Z'),
    ('90.01.Z', '90.20.A 90.20.B 90.20.C'),
    ('90.02.Z', '90.39.Z'),
    ('90.03.Z', '90.11.Z 90.12.Z 90.13.Z'),
    ('90.04.Z', '90.31.A 90.31.B'),
    ('91.01.A', '91.11.Z'),
    ('91.01.B', '91.12.Z'),
    ('91.02.Z', '91.21.A 91.21.B 91.21.C 91.30.Z'),
    ('91.03.Z', '91.22.Z'),
    ('91.04.Z', '91.41.A 91.41.B 91.42.Z'),
    ('95.11.Z', '95.10.Z'),
    ('95.29.Z', '95.40.Z'),
    ('96.01.Z', '96.10.Z'),
    ('96.02.Z', '96.21.Z 96.22.Z'),
    ('96.03.Z', '96.30.Z'),
    ('96.04.Z', '96.23.Z'),
    ('96.09.Z', '96.40.Z 96.91.Z 96.99.Z')
) v(code07, codes25), unnest(string_to_array(v.codes25, ' ')) c
on conflict (code25) do update set code07 = excluded.code07;

-- Główna branża spółki, zawsze jako podklasa PKD 2007. Kody PKD 2007 mają pierwszeństwo.
create or replace function public.web_primary_pkd()
returns table(entity_id uuid, code text, section text)
language sql stable security definer set search_path to 'public'
as $function$
  with codes as (
    select p.id, p.version, coalesce(p7.code, p.code) as code, coalesce(p7.section, p.section) as section
    from pkd_code p
    left join etl.pkd_2025_map m on p.version = '2025' and m.code25 = p.code
    left join pkd_code p7 on p.version = '2025' and p7.version = '2007' and p7.code = coalesce(m.code07, p.code)
    where p.version = '2007' or p7.id is not null
  )
  select distinct on (ep.entity_id) ep.entity_id, c.code, c.section
  from entity_pkd ep
  join codes c on c.id = ep.pkd_id
  where ep.valid_to is null
  order by ep.entity_id, (c.version = '2007') desc, ep.is_primary desc, c.code
$function$;
revoke execute on function public.web_primary_pkd() from public, anon, authenticated;

-- Liczba kodów PKD w tabeli wyszukiwarki obejmuje obie wersje; strona dostaje tabelę odpowiedników.
do $do$
declare
  d text;
  old_pk constant text := 'from entity_pkd ep join pkd_code p on p.id = ep.pkd_id and p.version = ''2007''';
begin
  d := pg_get_functiondef('public.refresh_web_entity()'::regprocedure);
  if position(old_pk in d) > 0 then
    execute replace(d, old_pk, 'from entity_pkd ep');
  end if;

  d := pg_get_functiondef('public.web_meta_build()'::regprocedure);
  if position('pkd2025_map' in d) = 0 then
    if position('''stats'', json_build_object(' in d) = 0 then
      raise exception 'Nie znaleziono fragmentu do zmiany w web_meta_build()';
    end if;
    execute replace(d, '''stats'', json_build_object(',
      '''pkd2025_map'', (select coalesce(json_object_agg(code25, code07), ''{}''::json) from etl.pkd_2025_map),
  ''stats'', json_build_object(');
  end if;
end
$do$;
