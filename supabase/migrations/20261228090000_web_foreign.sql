-- Spółki z zagranicznym wspólnikiem. KRS nie podaje kraju wspólnika, więc rozpoznajemy go po nazwie kraju
-- albo formie prawnej w nazwie (GmbH, B.V., s.r.o.). Bez rozpoznania: null, czyli spółka nie trafia do zestawienia.
create or replace function etl.foreign_kind(name text)
returns text
language sql
immutable
as $function$
  with a as (select regexp_replace(upper(coalesce(name, '')), '\s+', ' ', 'g') as u),
  -- „A.S.” (Czechy, Słowacja) i „AS” (Norwegia) to różne formy, więc rozdzielamy je przed usunięciem kropek
  b as (select u, regexp_replace(regexp_replace(u, ' *(Z SIEDZIB|Z/S ).*$', ''), '(?<!\.)(?<!\. )\mA\. ?S\M', 'A_S', 'g') as v from a),
  c as (select u, replace(regexp_replace(v, '\m(\w)\. ?(?=\w\M)', '\1', 'g'), '.', ' ') as n from b),
  d as (select u, n, (regexp_match(n, '^.*(?:\m|/)(GMBH|MBH|AG|KG|UG|AKTIENGESELLSCHAFT|HAFTUNG|BV|NV|BVBA|VENNOOTSCHAP|LTD|LIMITED|LLP|PLC|INC|LLC|CORP|CORPORATION|INCORPORATED|AB|AKTIEBOLAG|AKTIEBOLAGET|A/S|APS|AS|ASA|OY|OYJ|SRO|A_S|SPOL|SAS|SARL|S[ÀÁ]RL|S[AÀÁ] RL|SCSP|SCA|SOCI[ÉE]T[ÉE]|SPA|SRL|AZIONI|SL|SLU|SAU|SOCIEDAD|LDA|LIMITADA|UAB|SIA|OÜ|KFT|DOO|EOOD|OOD|SE)\M'))[1] as form from c)
  select case
    when u ~ '\m(NIEMC|NIEMIEC|RFN\M|AUSTRI|SZWAJCAR|LICHTENSTEIN|LIECHTENSTEIN)' then 'de'
    when u ~ '\m(HOLAND|HOLENDER|NIDERLAND|BELGI)' then 'nl'
    when u ~ '\m(WIELK(A|IEJ) BRYTANI|ANGIELSK|BRYTYJSK|ANGLI[AI]\M|CYPR|IRLANDI|MALTA\M)' then 'en'
    when u ~ '\m(USA\M|STAN(Y|ACH) ZJEDNOCZ|AMERYKAŃSK)' then 'us'
    when u ~ '\m(SZWECJ|SZWEDZK|DANI[AI]\M|DUŃSK|NORWEG|FINLANDI|FIŃSK)' then 'nordic'
    when u ~ '\m(CZECH|CZESK|SŁOWACJ|SŁOWACK)' then 'cz'
    when u ~ '\m(FRANCJ|FRANCUSK|LUKSEMBUR)' then 'fr'
    when u ~ '\m(WŁOCH|WŁOSK)' then 'it'
    when u ~ '\m(HISZPA|PORTUGALI)' then 'es'
    when u ~ '\m(LITW|LITEWSK|ŁOTW|ŁOTEWSK|ESTONI|ESTOŃSK)' then 'baltic'
    when u ~ '(Z OGRANICZON|\mSP\.? ?Z\M|FUNDACJA|GMINA|SKARB PAŃSTWA|STOWARZYSZENIE|SPÓŁDZIELNIA|FUNDUSZ|\mPOWIAT)' then null
    when form in ('GMBH','MBH','AG','KG','UG','AKTIENGESELLSCHAFT','HAFTUNG') then 'de'
    when form in ('BV','NV','BVBA','VENNOOTSCHAP') then 'nl'
    when form in ('LTD','LIMITED','LLP','PLC') then 'en'
    when form in ('INC','LLC','CORP','CORPORATION','INCORPORATED') then 'us'
    when form in ('AB','AKTIEBOLAG','AKTIEBOLAGET','A/S','APS','AS','ASA','OY','OYJ') then 'nordic'
    when form in ('SRO','A_S','SPOL') then 'cz'
    when form in ('SAS','SARL','SCSP','SCA') or form ~ '^(S[AÀÁ] ?RL|SOCI.T.)$' then 'fr'
    when form in ('SPA','SRL','AZIONI') then 'it'
    when form in ('SL','SLU','SAU','SOCIEDAD','LDA','LIMITADA') then 'es'
    when form in ('UAB','SIA','OÜ') then 'baltic'
    when form is not null then 'other'
  end from d;
$function$;

create table if not exists etl.web_foreign (
  krs text not null,
  kind text not null,
  holder text not null,
  pct numeric,
  holders integer not null,
  woj text not null,
  capital numeric,
  registered_at date,
  built_at timestamptz not null default now(),
  primary key (krs, kind)
);
create index if not exists web_foreign_capital on etl.web_foreign (capital desc nulls last);

-- Aktywne spółki, jeden wiersz na spółkę i grupę krajów; pokazujemy wspólnika z największym udziałem.
create or replace function public.refresh_web_foreign()
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  n integer;
begin
  -- bez kasowania: strona czyta tylko wiersze z ostatniego liczenia (built_at)
  insert into etl.web_foreign as t
  select krs, kind, (array_agg(holder order by pct desc nulls last, holder))[1], max(pct), count(distinct holder),
         max(woj), max(capital), max(registered_at), now()
  from (
    select e.krs::text as krs, h.kind,
           left(btrim(regexp_replace(regexp_replace(h.name, '\n.*$', ''), '\s+', ' ', 'g')), 120) as holder,
           case when r.ownership_pct > 0 and r.ownership_pct <= 100 then r.ownership_pct end as pct,
           lower(coalesce(e.voivodeship, '')) as woj, e.share_capital as capital, e.registered_at
    from (select id, name, etl.foreign_kind(name) as kind from public.entity where registry::text = 'foreign') h
    join public.relationship r on r.holder_entity_id = h.id
    join public.entity e on e.id = r.target_entity_id
    where h.kind is not null and r.is_current and r.role::text = 'shareholder'
      and e.krs is not null and e.status::text = 'active'
  ) a
  group by krs, kind
  on conflict (krs, kind) do update set holder = excluded.holder, pct = excluded.pct, holders = excluded.holders, woj = excluded.woj,
    capital = excluded.capital, registered_at = excluded.registered_at, built_at = excluded.built_at;
  get diagnostics n = row_count;
  analyze etl.web_foreign;
  return n;
end;
$function$;

create or replace function public.web_foreign(sort text default 'capital', kind text default null, woj text default null, lim integer default 200)
returns json
language sql
stable
security definer
set search_path to 'public'
as $function$
  with w as (
    select * from etl.web_foreign f where f.built_at = (select max(built_at) from etl.web_foreign) and (nullif(web_foreign.woj, '') is null or f.woj = lower(web_foreign.woj))
  ), f as (
    select * from w where nullif(web_foreign.kind, '') is null or w.kind = web_foreign.kind
  ), one as (
    -- bez wybranej grupy spółka z wspólnikami z dwóch grup ma być na liście raz
    select distinct on (krs) * from f order by krs, pct desc nulls last, kind
  ), top as (
    select *, row_number() over (order by
      case when web_foreign.sort = 'new' then registered_at end desc nulls last,
      case when web_foreign.sort = 'new' then null else capital end desc nulls last, krs) as rn
    from one
  )
  select json_build_object(
    'total', (select count(*) from one),
    'all', (select count(distinct krs) from w),
    'kinds', (select coalesce(json_agg(json_build_array(k, n) order by n desc, k), '[]'::json) from (select w.kind as k, count(*) as n from w group by 1) x),
    'rows', (select coalesce(json_agg(json_build_array(t.krs, e.slug, e.name, e.city, t.woj, t.capital, t.registered_at, t.kind, t.holder, t.pct, t.holders) order by t.rn), '[]'::json)
             from top t join public.entity e on e.krs = t.krs::bpchar where t.rn <= least(greatest(coalesce(lim, 200), 1), 500)));
$function$;

revoke all on table etl.web_foreign from public;
revoke all on function public.refresh_web_foreign() from public, anon, authenticated;
revoke all on function public.web_foreign(text, text, text, integer) from public, authenticated;
grant execute on function public.refresh_web_foreign() to service_role;
grant execute on function public.web_foreign(text, text, text, integer) to anon, service_role;

do $do$
declare d text := pg_get_functiondef('public.refresh_web_meta()'::regprocedure);
begin
  if position('refresh_web_foreign' in d) > 0 then return; end if;
  if position('perform public.refresh_web_addresses();' in d) = 0 then raise exception 'refresh_web_meta: brak miejsca na refresh_web_foreign'; end if;
  execute replace(d, 'perform public.refresh_web_addresses();', E'perform public.refresh_web_addresses();\n  perform public.refresh_web_foreign();');
end $do$;
select public.refresh_web_foreign();
