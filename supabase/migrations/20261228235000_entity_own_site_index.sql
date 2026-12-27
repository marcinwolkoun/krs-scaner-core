-- Filtr „ma własną stronę internetową” liczył etl.domain_key dla każdej spółki ze stroną (ok. 4 s, blisko limitu 5 s).
-- Indeks częściowy z tym samym warunkiem co w web_filter_sql: funkcja nie jest już wywoływana przy wyszukiwaniu.
create index if not exists entity_own_site_idx on public.entity (id) where website is not null and etl.domain_key(website) is not null;
