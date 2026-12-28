-- Filtr adresu i „pod tym samym adresem” czytały całą tabelę (0,8–1,6 s przy 240 tys. spółek, po pełnym KRS ok. 5 s).
-- Wyrażenia muszą być takie same jak w web_address_hits i web_same_address. Po zmianie: 3–35 ms.
set search_path = public, extensions;
create index if not exists entity_street_trgm on public.entity
  using gin (translate(lower(street), 'ąćęłńóśźż', 'acelnoszz') gin_trgm_ops) where krs is not null and street is not null;
create index if not exists entity_postal_building on public.entity
  using btree (postal_code text_pattern_ops, lower(building_no)) where krs is not null;
reset search_path;
