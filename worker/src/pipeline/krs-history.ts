/**
 * Skróty historii z odpisów pełnych (OdpisPelny) dla spółek, które już są w bazie. Dzieli limit zapytań
 * do API KRS z kolejką odpisów aktualnych, dlatego działa po niej, do końca czasu przeznaczonego na KRS.
 */
import type { Sql } from '../loaders/db.js';
import { HttpError } from '../connectors/core/http.js';
import type { withPolicies } from '../connectors/core/with-policies.js';
import type { ConnectorMode } from '../connectors/core/types.js';
import type { KrsExtract } from '../connectors/core/canonical.js';
import type { KrsQuery } from '../connectors/krs/connector.js';
import { summarizeHistory, type HistorySummary } from '../history/summary.js';

export interface HistoryStats { ok: number; missing: number; failed: number }

export async function syncHistory(sql: Sql, api: Pick<ReturnType<typeof withPolicies<KrsQuery, KrsExtract>>, 'fetchRaw'>,
  opts: { limit: number; mode: ConnectorMode; until: number; concurrency?: number }): Promise<HistoryStats> {
  const stats: HistoryStats = { ok: 0, missing: 0, failed: 0 };
  if (Date.now() >= opts.until || opts.limit <= 0) return stats;
  const todo = (await sql<{ krs: string }[]>`select k as krs from etl.krs_history_todo(${opts.limit}) k`).map((r) => r.krs);
  let buffer: HistorySummary[] = [];
  const flush = async (min: number) => {
    if (buffer.length < min || !buffer.length) return;
    const batch = buffer;
    buffer = [];
    const [r] = await sql<[{ n: number }]>`select etl.save_krs_history(${sql.json(batch as never)}) as n`;
    stats.ok += r!.n;
  };
  const skip = (krs: string, reason: string, days: number) => sql`
    insert into etl.krs_history_skip (krs, until, reason) values (${krs}, now() + make_interval(days => ${days}::int), ${reason.slice(0, 200)})
    on conflict (krs) do update set until = excluded.until, reason = excluded.reason`;
  let failuresInRow = 0;
  const worker = async () => {
    for (let krs = todo.shift(); krs && Date.now() < opts.until && failuresInRow < 10; krs = todo.shift()) {
      let summary: HistorySummary | null = null;
      try {
        const raws = await api.fetchRaw({ krs, kind: 'pelny' }, { mode: opts.mode, runId: 0 });
        summary = summarizeHistory(JSON.parse(Buffer.from(raws[0]!.body).toString('utf8')));
        failuresInRow = 0;
      } catch (e) {
        if (e instanceof HttpError && e.status === 404) { stats.missing++; await skip(krs, 'brak odpisu', 30); continue; }
        stats.failed++; failuresInRow++;
        await skip(krs, (e as Error).message, 1);
        continue;
      }
      if (!summary || summary.krs !== krs) { stats.failed++; await skip(krs, 'nieczytelny odpis', 30); continue; }
      buffer.push(summary);
      await flush(20);
    }
  };
  await Promise.all(Array.from({ length: opts.concurrency ?? 6 }, worker));
  await flush(1);
  return stats;
}
