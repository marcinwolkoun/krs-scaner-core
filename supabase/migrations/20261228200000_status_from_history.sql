-- Stan spółki (upadłość, likwidacja, restrukturyzacja) także ze skrótu historii.
-- Do 27.12.2026 mapper liczył zakończone postępowania jako trwające, a restrukturyzacji nie widział wcale
-- (inny klucz w API). Odpis pełny pobieramy dla każdej spółki, więc przy okazji poprawia stan bez osobnych zapytań.
do $do$
declare
  def text := pg_get_functiondef('etl.save_krs_history(jsonb)'::regprocedure);
  old_sql text := E'    n := n + 1;\n';
  new_sql text := E'    update entity set status = (x->>''status'')::entity_status, updated_at = now()\n'
    || E'    where id = eid and x ? ''status'' and status <> ''deregistered'' and status::text <> x->>''status''\n'
    || E'      and (x->>''entry_no'')::int >= coalesce((select max(k.entry_no) from krs_entry k where k.entity_id = eid), 0);\n'
    || old_sql;
begin
  if position('x ? ''status''' in def) > 0 then return; end if;
  if position(old_sql in def) = 0 then raise exception 'save_krs_history: nie znaleziono fragmentu do zmiany'; end if;
  execute replace(def, old_sql, new_sql);
end $do$;
