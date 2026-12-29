-- Kolejność „najnowsze postępowanie”: według daty otwarcia upadłości, likwidacji, restrukturyzacji albo zawieszenia.
do $$
declare
  d text := pg_get_functiondef('public.web_query(jsonb)'::regprocedure);
  a text := 'when ''subsidiaries'' then ''w.subsidiaries desc, ''';
begin
  if position('''proceeding''' in d) > 0 then return; end if;
  if position(a in d) = 0 then raise exception 'web_query: nie znaleziono miejsca na nową kolejność'; end if;
  execute replace(d, a, a || E'\n    when ''proceeding'' then ''w.status_since desc nulls last, ''');
end $$;
