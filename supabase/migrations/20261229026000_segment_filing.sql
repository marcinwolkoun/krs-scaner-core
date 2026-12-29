-- Profile grup (branża, region): ile spółek zalega ze sprawozdaniem.
-- duty = działające spółki z obowiązkiem; known = z odczytaną listą sprawozdań; late = termin minął ponad 30 dni temu.
-- Strona pokazuje udział dopiero, gdy known obejmuje większość duty.
do $$
declare d text;
begin
  d := pg_get_functiondef('public.web_segments(jsonb)'::regprocedure);
  if d like '%''filing''%' then return; end if;
  d := replace(d, '      ''proxy'', (select count(*) from f where has_proxy),
', '      ''proxy'', (select count(*) from f where has_proxy),
      ''filing'', (select json_build_object(
                  ''duty'', count(*) filter (where legal_form in (''sp_zoo'', ''sa'', ''psa'', ''ska'', ''cooperative'') and status not in (''deregistered'', ''suspended'')),
                  ''known'', count(fs_due),
                  ''late'', count(*) filter (where fs_due < current_date - 30)) from f),
');
  if d not like '%''filing''%' then raise exception 'web_segments: nie znaleziono miejsca na zmianę'; end if;
  execute d;
end $$;
