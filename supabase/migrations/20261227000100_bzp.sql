-- Przetargi krajowe: ogłoszenia o wyniku postępowania z Biuletynu Zamówień Publicznych (BZP, ezamowienia.gov.pl).
-- Źródło: publiczne API /mo-board/api/v1/notice (NoticeType = TenderResultNotice); dane publikowane też na dane.gov.pl na CC0.
-- Ładuje worker: npm run bzp (workflow bzp.yml), dzień po dniu od najnowszych.
-- Zapisujemy tylko wykonawców, którzy są spółkami lub organizacjami (nazwa z formą prawną albo NIP podmiotu z bazy).
-- Przedsiębiorcy będący osobami fizycznymi NIE trafiają do bazy; liczymy ich tylko w kolumnie winners.
-- Nowe tabele, bez zmian w istniejących. Wycofanie: usunąć public.web_company_bzp i tabele etl.bzp_*.

set lock_timeout = '3s';

create table if not exists etl.bzp_day (
  day date primary key,
  notices int not null,             -- ogłoszeń o wyniku tego dnia
  kept int not null,                -- zapisanych (z co najmniej jedną spółką)
  loaded_at timestamptz not null default now()
);

create table if not exists etl.bzp_notice (
  id int generated always as identity primary key,
  object_id uuid not null unique,   -- identyfikator w adresie ogłoszenia
  published date not null,
  title text not null,
  buyer text,
  buyer_city text,
  cpv text,
  winners smallint not null,        -- wszyscy wykonawcy z ogłoszenia, także pominięci
  consortium boolean not null default false, -- choć jedną część wygrali wykonawcy występujący wspólnie
  value numeric                     -- suma wartości umów w PLN, tylko przy jednym wykonawcy i bez konsorcjum
);

create table if not exists etl.bzp_winner (
  nip bigint not null,
  notice_id int not null references etl.bzp_notice(id) on delete cascade,
  primary key (nip, notice_id)
);
create index if not exists bzp_winner_notice on etl.bzp_winner (notice_id);

-- Wygrane przetargi krajowe podmiotu o danym NIP, 200 najnowszych. „from” = najstarszy wczytany dzień.
create or replace function public.web_company_bzp(p_nip text)
returns json
language plpgsql stable security definer
set search_path to 'public'
as $function$
declare
  res json;
begin
  if p_nip !~ '^\d{10}$' then return null; end if;
  select json_build_object(
    'from', (select min(day) from etl.bzp_day), 'to', (select max(day) from etl.bzp_day),
    'total', count(*),
    'items', coalesce(json_agg(json_build_array(x.object_id, x.published, x.title, x.buyer, x.buyer_city, x.cpv, x.value, x.winners, x.consortium)
                       order by x.published desc, x.id desc) filter (where x.rn <= 200), '[]'::json))
  into res
  from (select n.*, row_number() over (order by n.published desc, n.id desc) rn
        from etl.bzp_winner w join etl.bzp_notice n on n.id = w.notice_id where w.nip = p_nip::bigint) x;
  return res;
end
$function$;
revoke all on function public.web_company_bzp(text) from public;
grant execute on function public.web_company_bzp(text) to anon;
