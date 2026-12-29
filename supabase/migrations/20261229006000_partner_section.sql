-- Wspólnicy spółek osobowych w sekcji profilu: rola (komplementariusz, komandytariusz) i suma komandytowa.
-- Nazwiska osób w spółkach osobowych pozostają ukryte ('withheld'): zgoda właściciela serwisu z 26.12.2026
-- dotyczyła udziałowców, a tych spółek wtedy nie było w danych. Odsłonięcie: usunąć warunek „partnership”.
-- Wycofanie: treść funkcji z 20261226001300 i 20261226001400.
do $$
declare d text := pg_get_functiondef('public.web_company_shareholders(text)'::regprocedure); o text := d;
begin
  if position('partnership' in d) > 0 then return; end if;
  d := replace(d, 'select e.id from entity e', 'select e.id, e.legal_form in (''sp_j'', ''sp_k'', ''sp_p'', ''ska'') as partnership from entity e');
  d := replace(d, 'r.valid_from, r.updated_at
  from relationship r', 'r.valid_from, r.updated_at, r.role::text as role, r.function_title
  from relationship r');
  d := replace(d, 'r.role = ''shareholder'' and', 'r.role in (''shareholder'', ''general_partner'', ''limited_partner'') and');
  d := replace(d, 'then ''masked''
', 'then ''masked''
              when role <> ''shareholder'' or (select partnership from ent) then ''withheld''
');
  d := replace(d, '''since'', valid_from,', '''since'', valid_from,
      ''role'', role,
      ''limit'', case when role = ''limited_partner'' and function_title like ''SUMA KOMANDYTOWA %'' then substr(function_title, 18) end,');
  d := replace(d, 'order by ownership_pct desc nulls last,', 'order by (role = ''limited_partner''), ownership_pct desc nulls last,');
  if d not like '%as partnership%' or d not like '%r.function_title%' or d not like '%''general_partner''%' or d not like '%(select partnership%' or d not like '%''limit'', case%' or d not like '%order by (role%' then
    raise exception 'web_company_shareholders ma inną treść niż oczekiwana';
  end if;
  execute d;
end $$;
