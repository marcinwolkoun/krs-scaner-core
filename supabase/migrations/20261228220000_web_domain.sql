-- Wyszukiwanie spółek po domenie: strona internetowa i e-mail wpisane w KRS (dział 1).
-- Zwraca domenę i spółki, nigdy sam adres e-mail (bywa w nim nazwisko).

-- Domena rejestrowa z adresu strony, e-maila albo wpisanego tekstu; null, gdy to nie domena albo domena wspólna
-- (darmowa poczta, serwisy społecznościowe, kreatory stron), która nic nie mówi o spółce.
create or replace function etl.domain_key(t text) returns text
language plpgsql immutable strict parallel safe
set search_path to 'pg_catalog'
as $f$
declare
  h text := lower(btrim(t));
  p text[];
  n int;
  d text;
begin
  h := regexp_replace(h, '^[a-z]+:/*', '');
  h := regexp_replace(h, '^[^/@]*@', '');
  h := regexp_replace(h, '[/:?#,;[:space:]].*$', '');
  h := btrim(h, '.');
  if h !~ '^[[:alnum:]-]+(\.[[:alnum:]-]+)*\.[a-z][a-z0-9-]{1,23}$' then return null; end if;
  p := string_to_array(h, '.');
  n := array_length(p, 1);
  if n >= 3 and (
    (p[n] = 'pl' and p[n-1] = any (array['com','net','org','edu','gov','info','biz','waw','mil','aid','agro','atm','auto','gmina','gsm','mail','media','miasta','nieruchomosci','nom','pc','powiat','priv','realestate','rel','sex','shop','sklep','sos','szkola','targi','tm','tourism','travel','turystyka',
      'augustow','babia-gora','bedzin','beskidy','bialowieza','bialystok','bielawa','bieszczady','boleslawiec','bydgoszcz','bytom','cieszyn','czeladz','czest','dlugoleka','elblag','elk','glogow','gniezno','gorlice','grajewo','ilawa','jaworzno','jelenia-gora','jgora','kalisz','karpacz','kartuzy','kaszuby','katowice','kazimierz-dolny','kepno','ketrzyn','klodzko','kobierzyce','kolobrzeg','konin','konskowola','krakow','kutno','lapy','lebork','legnica','lezajsk','limanowa','lomza','lowicz','lubin','lublin','lukow','malbork','malopolska','mazowsze','mazury','mielec','mielno','mragowo','naklo','nowaruda','nysa','olawa','olecko','olkusz','olsztyn','opoczno','opole','ostroda','ostroleka','ostrowiec','ostrowwlkp','pila','pisz','podhale','podlasie','polkowice','pomorskie','pomorze','poznan','prochowice','pruszkow','przeworsk','pulawy','radom','rawa-maz','rybnik','rzeszow','sanok','sejny','skoczow','slask','slupsk','sopot','sosnowiec','stalowa-wola','starachowice','stargard','suwalki','swidnica','swiebodzin','swinoujscie','szczecin','szczytno','tarnobrzeg','tgory','torun','turek','tychy','ustka','walbrzych','warmia','warszawa','wegrow','wielun','wlocl','wloclawek','wodzislaw','wolomin','wroc','wroclaw','zachpomor','zagan','zakopane','zarow','zgora','zgorzelec','gda','gdansk','gdynia','lodz','gliwice']))
    or (p[n] = 'uk' and p[n-1] in ('co','org','ltd','plc'))
    or (length(p[n]) = 2 and p[n-1] = 'com' and p[n] <> 'pl')) then
    d := p[n-2] || '.' || p[n-1] || '.' || p[n];
  else
    if p[n] = 'pl' and p[n-1] in ('com','net','org','edu','gov','info','biz','waw') then return null; end if;
    d := p[n-1] || '.' || p[n];
  end if;
  if d = any (array['gmail.com','gmail.pl','googlemail.com','google.com','wp.pl','wp.eu','op.pl','interia.pl','interia.eu','interia.com','o2.pl','02.pl','onet.pl','onet.eu','onet.com.pl','vp.pl','poczta.fm','poczta.pl','tlen.pl','icloud.com','me.com','outlook.com','outlook.pl','hotmail.com','live.com','yahoo.com','yahoo.pl','post.pl','protonmail.com','proton.me','pm.me','int.pl','gazeta.pl','mail.ru','mail.com','yandex.ru','yandex.com','neostrada.pl','data.pl','go2.pl','ukr.net','i.ua','home.pl','hot.pl','internetdsl.pl','idsl.pl','autograf.pl','buziaczek.pl','amorki.pl','spoko.pl','gmx.de','gmx.com','web.de','aol.com','msn.com','qq.com','163.com',
    'facebook.com','facebook.pl','fb.com','instagram.com','linkedin.com','youtube.com','tiktok.com','x.com','twitter.com','allegro.pl','olx.pl','booking.com','wixsite.com','wix.com','wordpress.com','blogspot.com','weebly.com','webnode.pl','webnode.com.pl','business.site','github.io','linktr.ee','epizy.com','home.blog']) then return null; end if;
  return d;
end;
$f$;

-- Prawo wykonania zostaje domyślne (PUBLIC): funkcji używa indeks przy każdym zapisie etl_worker, a anon nie ma dostępu do schematu etl.
create index if not exists entity_website_domain_idx on public.entity (etl.domain_key(website)) where website is not null;
create index if not exists entity_email_domain_idx on public.entity (etl.domain_key(email)) where email is not null;

-- {domain, www, mail, rows: [[krs, nazwa, slug, miejscowość, status, "www"|"mail"]]}; domain = null, gdy tekst nie jest domeną spółki.
create or replace function public.web_domain(q text, lim int default 20) returns json
language plpgsql stable security definer
set search_path to 'public'
as $f$
declare
  d text := etl.domain_key(left(q, 300));
  r json;
begin
  if d is null then return json_build_object('domain', null, 'www', 0, 'mail', 0, 'rows', '[]'::json); end if;
  with hit as (
    select id, min(k) as k from (
      select e.id, 1 as k from entity e where e.website is not null and etl.domain_key(e.website) = d and e.krs is not null
      union all
      select e.id, 2 from entity e where e.email is not null and etl.domain_key(e.email) = d and e.krs is not null) u
    group by id),
  top as (
    select e.krs, e.name, e.slug, e.city, e.status::text as status, h.k
    from hit h join entity e on e.id = h.id
    order by h.k, (e.status::text = 'active') desc, e.krs limit least(greatest(lim, 1), 100))
  select json_build_object('domain', d,
    'www', (select count(*) from hit where k = 1), 'mail', (select count(*) from hit where k = 2),
    'rows', coalesce((select json_agg(json_build_array(krs, name, slug, city, status, case k when 1 then 'www' else 'mail' end) order by k, (status = 'active') desc, krs) from top), '[]'::json)) into r;
  return r;
end;
$f$;

revoke all on function public.web_domain(text, int) from public;
grant execute on function public.web_domain(text, int) to anon, authenticated, service_role;
