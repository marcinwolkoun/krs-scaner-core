-- entry_changes odebrano wszystkim, a load_krs_extract działa z uprawnieniami workera: bez tego zapis odpisów się nie udaje.
grant execute on function etl.entry_changes(public.entity, uuid, text, uuid[], uuid[], boolean), etl.address_line(public.entity) to etl_worker;
