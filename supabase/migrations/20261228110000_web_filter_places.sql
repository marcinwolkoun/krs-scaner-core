-- Filtr `places` (szukanie spółek w promieniu od miejscowości). Reszta web_filter_sql bez zmian.
create or replace function public.web_filter_sql(p jsonb)
returns text
language plpgsql stable
set search_path to 'public'
as $function$
declare
  c text[] := array['true'];
  arr text[];
  v text;
begin
  v := nullif(p->>'pkd', '');
  if v ~ '^[A-Z]$' then c := c || format('w.section = %L', v);
  elsif v is not null then c := c || format('w.primary_code like %L', v || '%'); end if;
  if nullif(p->>'woj', '') is not null then c := c || format('w.woj = %L', lower(p->>'woj')); end if;
  if nullif(p->>'city', '') is not null then c := c || format('w.city = %L', upper(p->>'city')); end if;
  if jsonb_typeof(p->'cities') = 'array' then
    arr := array(select upper(jsonb_array_elements_text(p->'cities')));
    c := c || format('w.city = any(%L::text[])', arr);
  end if;
  -- szukanie w promieniu: {"mazowieckie": ["PIASECZNO", ...], ...}; para województwo i miejscowość, bo nazwy się powtarzają
  if jsonb_typeof(p->'places') = 'object' then
    -- po jednym warunku na województwo; przy 1400 miejscowościach to 2-3 razy szybciej niż złączenie z listą
    v := (select string_agg(format('(w.woj = %L and w.city = any(%L::text[]))', k.key, array(select jsonb_array_elements_text(k.value))), ' or ') from jsonb_each(p->'places') k);
    c := c || ('(' || coalesce(v, 'false') || ')');
  end if;
  if nullif(btrim(p->>'addr'), '') is not null then
    c := c || format('w.id in (select a.id from public.web_address_hits(%L) a)', p->>'addr');
  end if;
  if jsonb_typeof(p->'status') = 'array' and p->'status' <> '[]' then
    arr := array(select jsonb_array_elements_text(p->'status'));
    c := c || format('w.status = any(%L::text[])', arr);
  end if;
  if jsonb_typeof(p->'form') = 'array' and p->'form' <> '[]' then
    arr := array(select jsonb_array_elements_text(p->'form'));
    c := c || format('w.legal_form = any(%L::text[])', arr);
  end if;
  if p->>'cap_min' is not null then c := c || format('w.capital >= %L::numeric', (p->>'cap_min')::numeric); end if;
  if p->>'cap_max' is not null then c := c || format('w.capital <= %L::numeric', (p->>'cap_max')::numeric); end if;
  if p->>'reg_from' is not null then c := c || format('w.registered_at >= %L::date', make_date((p->>'reg_from')::int, 1, 1)); end if;
  if p->>'reg_to' is not null then c := c || format('w.registered_at < %L::date', make_date((p->>'reg_to')::int + 1, 1, 1)); end if;
  if p->>'board_min' is not null then c := c || format('w.board >= %s', (p->>'board_min')::int); end if;
  if p->>'board_max' is not null then c := c || format('w.board <= %s', (p->>'board_max')::int); end if;
  c := c || case p->>'grp'
    when 'any' then array['(w.corp_holders > 0 or w.subsidiaries > 0)']
    when 'parent' then array['w.subsidiaries > 0']
    when 'sub' then array['w.corp_holders > 0']
    when 'none' then array['w.corp_holders = 0 and w.subsidiaries = 0']
    else array[]::text[] end;
  if coalesce((p->>'proxy')::boolean, false) then c := c || 'w.has_proxy'::text; end if;
  if p->>'rev_min' is not null then c := c || format('w.revenue >= %L::numeric', (p->>'rev_min')::numeric); end if;
  if p->>'rev_max' is not null then c := c || format('w.revenue <= %L::numeric', (p->>'rev_max')::numeric); end if;
  return array_to_string(c, ' and ');
end;
$function$;
