-- Podział wpisów na okresy po 12 pełnych miesięcy i filtr województwa. Wszystko wycofywane.
begin;
insert into etl.web_coverage (id, complete_from) values (1, (date_trunc('month', current_date) - interval '40 months')::date)
  on conflict (id) do update set complete_from = excluded.complete_from;
create temp table s as select id, row_number() over (order by id) as i from etl.web_entity order by id limit 6;
update etl.web_entity e set primary_code = case when s.i <= 4 then '41.20.Z' end, woj = case when s.i = 2 then 'opolskie' else 'mazowieckie' end,
  registered_at = (date_trunc('month', current_date) + case s.i
    when 1 then interval '-1 day' when 2 then interval '-12 months' when 3 then interval '-12 months -1 day'
    when 4 then interval '0' when 5 then interval '-36 months' else interval '-36 months -1 day' end)::date
from s where s.id = e.id;
select etl.refresh_growth();
do $$
declare a jsonb := public.web_growth('{}')::jsonb; b jsonb := public.web_growth('{"woj":"Opolskie"}')::jsonb;
begin
  -- bieżący miesiąc i wpisy starsze niż trzy pełne okresy nie wchodzą
  if a->'total' <> '[2, 1, 1]' then raise exception 'total: %', a->'total'; end if;
  if a->'rows'->0->>0 <> '41' or a->'rows'->0->3 <> '[2, 1, 0]' then raise exception 'rows: %', a->'rows'; end if;
  if b->'total' <> '[1, 0, 0]' or jsonb_array_length(b->'woj') <> 2 then raise exception 'woj: %', b; end if;
end $$;
rollback;
