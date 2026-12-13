-- =====================================================================
-- KRS Scaner :: SEO – slugi, reguła indeksowania, źródło map strony
-- Adresy (ustalone w analizie SEO, sekcja 7):
--   /spolka/{krs}/{slug}   /pkd/{kod}/{slug}   /region/{wojewodztwo}/{miasto}
-- Numer jest kluczem, slug ozdobą: frontend przekierowuje 301 na właściwy slug.
-- =====================================================================

-- 'KODWERK SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ' -> 'kodwerk-sp-z-o-o'
create or replace function public.slugify(txt text, max_len integer default 80)
returns text language sql immutable parallel safe strict set search_path = public, extensions as $$
  with s as (
    select trim(both '-' from regexp_replace(
             regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
               public.normalize_text(txt),
               '\mspolka z ograniczona odpowiedzialnoscia\M', 'sp z o o', 'g'),
               '\mspolka komandytowo akcyjna\M', 'ska', 'g'),
               '\mprosta spolka akcyjna\M', 'psa', 'g'),
               '\mspolka akcyjna\M', 'sa', 'g'),
               '\mspolka komandytowa\M', 'sp k', 'g'),
               '\mspolka jawna\M', 'sp j', 'g'),
               '\mspolka partnerska\M', 'sp p', 'g'),
             '[^a-z0-9]+', '-', 'g')) as v
  )
  -- przycięcie do max_len bez urywania słowa w połowie
  select case when length(v) <= max_len then v
              else coalesce(nullif(regexp_replace(left(v, max_len + 1), '-[^-]*$', ''), ''), left(v, max_len)) end
  from s
$$;

alter table public.entity   add column slug text generated always as (public.slugify(name)) stored;
alter table public.pkd_code add column name_slug text generated always as (public.slugify(name, 70)) stored;

-- Karta jest indeksowalna, gdy ma treść poza samymi danymi rejestrowymi:
-- przynajmniej jedno obowiązujące sprawozdanie. Tę samą regułę stosuje
-- frontend (meta robots) i generator map strony.
create or replace view public.v_entity_seo with (security_invoker = true) as
select e.id, e.krs, e.slug, e.name, e.city, e.voivodeship, e.status,
       '/spolka/' || e.krs || '/' || e.slug as path,
       (e.krs is not null and e.status <> 'deregistered' and fs.last_statement is not null) as indexable,
       greatest(e.updated_at, fs.last_statement, k.last_entry, rf.last_flag) as lastmod
from public.entity e
left join lateral (select max(f.created_at) as last_statement from public.financial_statement f
                   where f.entity_id = e.id and f.is_effective) fs on true
left join lateral (select max(k.entry_date)::timestamptz as last_entry from public.krs_entry k where k.entity_id = e.id) k on true
left join lateral (select max(greatest(r.raised_at, coalesce(r.cleared_at, r.raised_at))) as last_flag from public.risk_flag r where r.entity_id = e.id) rf on true
where e.registry in ('krs_p', 'krs_s');

-- Wszystkie adresy do map strony, z lastmod i typem (jeden plik mapy na typ).
create or replace view public.v_sitemap_entry with (security_invoker = true) as
select 'spolki'::text as kind, path, lastmod from public.v_entity_seo where indexable
union all
select 'pkd', '/pkd/' || c.code || '/' || c.name_slug, max(a.computed_at)
from public.pkd_code c join public.pkd_aggregate a on a.pkd_id = c.id
where a.region = 'PL' and a.size_class = 'all' and a.entities_reporting > 0
group by c.code, c.name_slug
union all
select 'regiony', '/region/' || public.slugify(s.voivodeship) || '/' || public.slugify(s.city), max(s.lastmod)
from public.v_entity_seo s
where s.indexable and s.voivodeship is not null and s.city is not null
group by s.voivodeship, s.city
having count(*) >= 3;   -- strona regionu dopiero przy kilku spółkach (bez cienkiej treści)

-- Bucket na mapy strony (publiczny odczyt). Lokalnie bez schematu storage pomijamy.
do $$
begin
  if exists (select 1 from information_schema.schemata where schema_name = 'storage') then
    insert into storage.buckets (id, name, public) values ('seo', 'seo', true) on conflict (id) do nothing;
  end if;
end $$;
