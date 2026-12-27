-- Data „od” przy powiązaniach. Odpis aktualny nie podaje, od kiedy ktoś jest wspólnikiem albo członkiem zarządu.
-- Dotąd pierwsze wczytanie spółki wpisywało datę rejestracji albo dzień pobrania, co strona, raport i API
-- pokazywały jako początek powiązania. Teraz data jest tylko wtedy, gdy ją znamy: zmianę zauważyliśmy między
-- dwoma pobraniami albo spółka ma dopiero pierwszy wpis. Dokładne daty nadal pokazuje historia z odpisu pełnego.
-- Wycofanie: treść funkcji z 20261226000900 i 20261222000100.
do $$
declare d text; o text;
begin
  d := pg_get_functiondef('etl.load_krs_extract(jsonb)'::regprocedure);
  if position('owners_known' in d) = 0 then
    o := d;
    d := replace(d, '  existed uuid[];', '  existed uuid[];
  owners_known boolean;');
    d := replace(d, '  for rel in select * from jsonb_array_elements(coalesce(x->''rels''', '  owners_known := exists (select 1 from relationship where id = any(existed) and role in (''shareholder'', ''general_partner'', ''limited_partner''));
  for rel in select * from jsonb_array_elements(coalesce(x->''rels''');
    d := replace(d, 'case when is_new then (e->>''registered_at'')::date else as_of end)', 'case
          when (x->''entry''->>''no'')::int = 1 then (e->>''registered_at'')::date
          when cardinality(existed) = 0 then null
          when rel->>''role'' in (''shareholder'', ''general_partner'', ''limited_partner'') and not owners_known then null
          else as_of end)');
    if d not like '%owners_known := exists%' or d not like '%cardinality(existed) = 0%' or d not like '%owners_known boolean%' then raise exception 'load_krs_extract ma inną treść niż oczekiwana'; end if;
    execute d;
  end if;

  d := pg_get_functiondef('public.web_relations(text[],uuid[])'::regprocedure);
  if position('created_at' in d) = 0 then
    d := replace(d, 'r.ownership_pct, r.shares_value, r.valid_from
  from relationship r', 'r.ownership_pct, r.shares_value, r.valid_from, r.created_at
  from relationship r');
    d := replace(d, 'r.ownership_pct, r.shares_value, r.valid_from, p.first_name', 'r.ownership_pct, r.shares_value,
         -- wiersze sprzed 28.12.2026: data z pierwszego wczytania spółki nie jest początkiem powiązania
         case when r.created_at >= ''2026-12-28'' or exists (select 1 from relationship b where b.target_entity_id = r.target_entity_id
                and b.valid_to is null and b.created_at < r.created_at - interval ''10 minutes'') then r.valid_from end as valid_from,
         p.first_name');
    if (length(d) - length(replace(d, 'created_at', ''))) / length('created_at') <> 6 then raise exception 'web_relations ma inną treść niż oczekiwana'; end if;
    execute d;
  end if;
end $$;

update public.relationship r set valid_from = null
from public.entity e
where e.id = r.target_entity_id and r.source = 'krs' and r.valid_from is not null and r.created_at >= '2026-12-27 23:00+00'
  and (r.role in ('general_partner', 'limited_partner') or (r.role = 'shareholder' and e.legal_form in ('sp_j', 'sp_p')));
