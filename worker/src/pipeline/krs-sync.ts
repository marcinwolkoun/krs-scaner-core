/**
 * Masowe zasilanie spółkami z oficjalnego API KRS.
 *  1. odkrywanie numerów: biuletyn zmian (GET /api/krs/Biuletyn/{data}), archiwum MSiG, spółki-matki,
 *  2. przetwarzanie kolejki: odpis aktualny -> loadKrsExtract (z polityką rate limit / retry konektora).
 * Tempo: domyślnie 2 zapytania/s (rateLimit konektora); 10 000 spółek ~ 1,5 h.
 */
import type { Sql } from '../loaders/db.js';
import { httpGet, HttpError } from '../connectors/core/http.js';
import { KRS_BASE_URL } from '../connectors/krs/connector.js';
import { CircuitOpenError, type withPolicies } from '../connectors/core/with-policies.js';
import type { KrsQuery } from '../connectors/krs/connector.js';
import { struckOffDate } from '../connectors/krs/struck.js';
import type { KrsExtract } from '../connectors/core/canonical.js';
import type { ConnectorMode } from '../connectors/core/types.js';
import { loadKrsExtractSafely } from '../loaders/krs-loader.js';
import { saveRawDocument } from '../loaders/raw-document.js';

type KrsApi = ReturnType<typeof withPolicies<KrsQuery, KrsExtract>>;

/** Lista numerów KRS zmienionych danego dnia (bez duplikatów, 10 cyfr). */
export async function fetchBulletin(date: string): Promise<string[]> {
  const { body } = await httpGet(`${KRS_BASE_URL}/Biuletyn/${date}`);
  const list = JSON.parse(Buffer.from(body).toString('utf8')) as string[];
  return [...new Set(list.map((n) => String(n).padStart(10, '0')))];
}

export const isoDays = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
};

export async function enqueue(sql: Sql, numbers: string[], reason: string, priority: number): Promise<number> {
  let n = 0;
  for (let i = 0; i < numbers.length; i += 5000) {
    const [r] = await sql<[{ n: number }]>`select etl.enqueue_krs(${numbers.slice(i, i + 5000)}::text[], ${reason}, ${priority}::smallint) as n`;
    n += r!.n;
  }
  return n;
}

/**
 * Systematyczne przejście po numerach KRS (nadawane kolejno od 0000000001). Każde wywołanie
 * dokłada do kolejki kolejne `count` numerów za najwyższym już dodanym z powodu "zakres"
 * (najniższy priorytet, więc nie wypiera zmian z biuletynu). Numer bez odpisu kończy jako 404.
 */
export async function discoverRange(sql: Sql, count: number, maxKrs = 1_400_000): Promise<{ from: number; to: number; added: number }> {
  const [r] = await sql<[{ position: string } | undefined]>`select position from etl.backfill_cursor where name = 'krs'`;
  const from = Number(r?.position ?? 0) + 1;
  const to = Math.min(from + count - 1, maxKrs);
  if (from > to) return { from, to, added: 0 };
  // tylko numery, których jeszcze nie ma w kolejce (bez ponownego pobierania znanych spółek)
  const [ins] = await sql<[{ n: number }]>`
    with ins as (
      insert into etl.krs_queue (krs, priority, reason)
      select lpad(g::text, 10, '0'), 9, 'zakres' from generate_series(${from}::bigint, ${to}::bigint) g
      on conflict (krs) do nothing returning 1)
    select count(*)::int as n from ins`;
  await sql`insert into etl.backfill_cursor (name, position) values ('krs', ${to})
            on conflict (name) do update set position = excluded.position, updated_at = now()`;
  return { from, to, added: ins!.n };
}

/**
 * Zakres od najnowszych numerów w dół, aż do miejsca, do którego doszedł kursor rosnący (`discoverRange`).
 * Nowe spółki są najczęściej szukane, a numery z góry prawie zawsze istnieją. Priorytet 7: przed starymi numerami z zakresu.
 */
export async function discoverNewest(sql: Sql, count: number): Promise<{ from: number; to: number; added: number }> {
  const [r] = await sql<[{ low: number; top: number }]>`
    select coalesce((select position from etl.backfill_cursor where name = 'krs'), 0)::int as low,
           coalesce((select position from etl.backfill_cursor where name = 'krs-od-najnowszych'), (select max(krs)::bigint + 1 from etl.krs_queue), 1)::int as top`;
  const to = r!.top - 1;
  const from = Math.max(r!.low + 1, to - count + 1);
  if (from > to) return { from, to, added: 0 };
  const [ins] = await sql<[{ n: number }]>`
    with ins as (
      insert into etl.krs_queue (krs, priority, reason)
      select lpad(g::text, 10, '0'), 7, 'zakres' from generate_series(${from}::bigint, ${to}::bigint) g
      on conflict (krs) do nothing returning 1)
    select count(*)::int as n from ins`;
  await sql`insert into etl.backfill_cursor (name, position) values ('krs-od-najnowszych', ${from})
            on conflict (name) do update set position = excluded.position, updated_at = now()`;
  return { from, to, added: ins!.n };
}

export async function discoverFromBulletin(sql: Sql, dates: string[], log = console.log) {
  let total = 0;
  for (const d of dates) {
    const list = await fetchBulletin(d);
    total += await enqueue(sql, list, `biuletyn ${d}`, 1);
    log(`biuletyn ${d}: ${list.length} numerów`);
  }
  return total;
}

export async function discoverFromMsig(sql: Sql) {
  const rows = await sql<{ krs: string }[]>`select distinct krs from etl.msig_person_event`;
  return enqueue(sql, rows.map((r) => r.krs), 'msig', 5);
}

/** Ile nowych numerów z zakresu dołożyć, żeby w kolejce czekało ich `target` (nie rośnie bez końca, gdy przebiegi nie nadążają). */
export async function rangeTopUp(sql: Sql, target: number): Promise<number> {
  const [r] = await sql<[{ n: number }]>`select count(*)::int as n from etl.krs_queue where done_at is null and priority = 7`;
  return Math.max(0, target - r!.n);
}

/** Spółki-matki i inni wspólnicy z numerem KRS, których jeszcze nie ma w bazie. */
export async function discoverFromHolders(sql: Sql) {
  const rows = await sql<{ krs: string }[]>`
    select distinct e.krs from public.entity e
    join public.relationship r on r.holder_entity_id = e.id
    where e.krs is not null and not exists (select 1 from etl.raw_document d where d.source = 'krs' and d.external_id = e.krs)`;
  return enqueue(sql, rows.map((r) => r.krs), 'wspólnik', 3);
}

/** Zwraca do kolejki pozycje, których nie przetworzono (bez zwiększania licznika prób). */
async function releaseUnprocessed(sql: Sql, items: { krs: string }[]) {
  if (!items.length) return;
  await sql`update etl.krs_queue set attempts = greatest(attempts - 1, 0), next_due_at = now()
            where krs in ${sql(items.map((i) => i.krs))}`;
}

/**
 * Spółka z bazy bez aktualnego odpisu: sprawdza w odpisie pełnym, czy została wykreślona, i zapisuje to w statusie.
 * Bez tego wykreślone spółki zostawałyby na stronie jako czynne. Numerów spoza bazy nie dodajemy.
 */
export async function markStruckOff(sql: Sql, api: Pick<KrsApi, 'fetchRaw'>, krs: string, mode: ConnectorMode): Promise<boolean> {
  const [known] = await sql`select 1 from public.entity where krs = ${krs} and status <> 'deregistered'`;
  if (!known) return false;
  const raws = await api.fetchRaw({ krs, kind: 'pelny' }, { mode, runId: 0 });
  const date = struckOffDate(JSON.parse(Buffer.from(raws[0]!.body).toString('utf8')));
  if (!date) return false;
  await sql`update public.entity set status = 'deregistered', deregistered_at = ${date}, status_since = ${date} where krs = ${krs}`;
  return true;
}

export interface ProcessStats { ok: number; struckOff: number; notFound: number; failed: number; relationships: number }

export async function processQueue(sql: Sql, api: KrsApi, opts: { limit: number; mode: ConnectorMode; concurrency?: number; maxMinutes?: number; log?: (m: string) => void;
  /** Tylko spółki, które już są w bazie (aktualizacja po wpisach z biuletynu), bez dodawania nowych – gdy baza jest blisko limitu planu. */
  onlyExisting?: boolean }): Promise<ProcessStats> {
  // Limit czasu: po nim nie bierzemy nowych pozycji, a niezrobione wracają do kolejki (kolejne kroki zdążą się wykonać).
  const deadline = opts.maxMinutes ? Date.now() + opts.maxMinutes * 60_000 : Infinity;
  const stats: ProcessStats = { ok: 0, struckOff: 0, notFound: 0, failed: 0, relationships: 0 };
  const batch = await sql<{ krs: string; priority: number }[]>`
    update etl.krs_queue q set attempts = attempts + 1, last_attempt_at = now(), next_due_at = now() + interval '30 minutes'
    where krs in (select krs from etl.krs_queue where done_at is null and next_due_at <= now()
                    and (${!!opts.onlyExisting} = false or exists (select 1 from public.entity e where e.krs = etl.krs_queue.krs::bpchar))
                  order by priority, next_due_at, krs desc limit ${opts.limit} for update skip locked)
    returning krs, priority`;
  // „returning” nie zachowuje kolejności z podzapytania, a w limicie czasu mieści się tylko część partii
  const work = [...batch].sort((a, b) => a.priority - b.priority);
  let breakerWaits = 0;
  const worker = async () => {
    for (let item = work.shift(); item; item = work.shift()) {
      if (Date.now() >= deadline) { await releaseUnprocessed(sql, [item, ...work.splice(0)]); return; }
      try {
        const { raws, mapped } = await api.fetchAndMap({ krs: item.krs }, { mode: opts.mode, runId: 0 });
        // równolegle: to dwie niezależne rundy do bazy, a ślad pobrania zostaje także przy nieudanym zapisie
        const [r] = await Promise.all([loadKrsExtractSafely(sql, mapped[0]!, { source: 'krs' }), saveRawDocument(sql, raws[0]!)]);
        stats.ok++; stats.relationships += r.relationshipsAdded;
        await sql`update etl.krs_queue set done_at = now(), last_error = null where krs = ${item.krs}`;
      } catch (e) {
        // Źródło chwilowo niedostępne (breaker): czekamy zamiast oznaczać kolejne pozycje jako błędne.
        if (e instanceof CircuitOpenError) {
          if (++breakerWaits > 6) { await releaseUnprocessed(sql, [item, ...work.splice(0)]); return; }
          opts.log?.(`${(e as Error).message}; czekam 60 s`);
          work.unshift(item);
          await new Promise((r) => setTimeout(r, 60_000));
          continue;
        }
        const notFound = e instanceof HttpError && e.status === 404;
        if (notFound) {
          try {
            if (await markStruckOff(sql, api, item.krs, opts.mode)) stats.struckOff++;
          } catch (err) {
            // odpisu pełnego może nie być; przy innym błędzie ponawiamy później, żeby nie zgubić wykreślenia
            if (!(err instanceof HttpError && err.status === 404)) {
              stats.failed++;
              await sql`update etl.krs_queue set last_error = ${`wykreślenie: ${String((err as Error).message)}`.slice(0, 500)}, next_due_at = now() + interval '2 hours' where krs = ${item.krs}`;
              continue;
            }
          }
        }
        if (notFound) stats.notFound++; else stats.failed++;
        await sql`update etl.krs_queue set last_error = ${String((e as Error).message).slice(0, 500)},
                    done_at = ${notFound ? sql`now()` : null},
                    next_due_at = now() + make_interval(mins => least(7 * 24 * 60, 15 * power(2, least(attempts, 12)))::int)
                  where krs = ${item.krs}`;
        opts.log?.(`${item.krs}: ${(e as Error).message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: opts.concurrency ?? 2 }, worker));
  return stats;
}
