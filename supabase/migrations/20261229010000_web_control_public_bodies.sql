-- web_control: nazwa podmiotu spoza KRS także dla Skarbu Państwa, samorządów, uczelni i kościelnych osób prawnych.
do $$
declare d text := pg_get_functiondef('public.web_control(text)'::regprocedure);
begin
  if position('skarb pa' in d) = 0 then
    d := replace(d, '(cur.registry = ''foreign'' and etl.foreign_kind(cur.name) is not null)',
      '(cur.registry = ''foreign'' and etl.foreign_kind(cur.name) is not null) or cur.name ~* ''^"?(skarb pa[nń]stwa|gmina|miasto|powiat|wojew[oó]dztwo|zwi[aą]zek (gmin|powiat)|uniwersytet|politechnika|akademia|parafia|diecezja|archidiecezja)(\s|$)''');
    if position('skarb pa' in d) = 0 then raise exception 'web_control ma inną treść niż oczekiwana'; end if;
    execute d;
  end if;
end $$;
