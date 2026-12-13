import type { RawFetch } from '../connectors/core/types.js';
import type { Sql } from './db.js';

/** Zapis surowej odpowiedzi w etl.raw_document (deduplikacja po SHA-256). Zwraca id. */
export async function saveRawDocument(sql: Sql, raw: RawFetch, storagePath: string | null = null): Promise<string> {
  const isJson = raw.contentType.includes('json');
  // RAW_DOCUMENT_PAYLOAD=none: zapisujemy tylko metadane i skrót (oszczędność miejsca w bazie, np. plan Free Supabase).
  const keepPayload = process.env.RAW_DOCUMENT_PAYLOAD !== 'none';
  const payload = keepPayload && isJson && !storagePath ? JSON.parse(Buffer.from(raw.body).toString('utf8')) : null;
  // Bez treści i bez pliku: znacznik "omitted:" spełnia warunek raw_doc_has_body i mówi, że treści nie zachowano.
  if (!keepPayload && !storagePath) storagePath = `omitted:${raw.source}/${raw.kind}/${raw.externalId}`;
  const [row] = await sql<{ id: string }[]>`
    insert into etl.raw_document (source, external_id, kind, fetched_at, content_sha256, content_type, size_bytes, storage_path, payload)
    values (${raw.source}, ${raw.externalId}, ${raw.kind}, ${raw.fetchedAt}, ${Buffer.from(raw.sha256, 'hex')},
            ${raw.contentType}, ${raw.body.byteLength}, ${storagePath}, ${payload === null ? null : sql.json(payload)})
    on conflict (source, kind, external_id, content_sha256) do update set fetched_at = excluded.fetched_at
    returning id`;
  return row!.id;
}
