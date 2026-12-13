import type { Sql } from '../loaders/db.js';
import { buildSitemaps, type SitemapEntry } from './sitemap.js';
import type { FileWriter } from './storage.js';

/** Czyta adresy z widoku v_sitemap_entry, buduje mapy i zapisuje je (najpierw pliki, na końcu indeks). */
export async function publishSitemaps(sql: Sql, writer: FileWriter, opts: { baseUrl: string; publicPrefix: string; maxUrls?: number }) {
  const rows = await sql<SitemapEntry[]>`select kind, path, lastmod from public.v_sitemap_entry`;
  const files = buildSitemaps(rows, opts);
  const [index, ...parts] = files;
  for (const f of parts) await writer.put(f.name, f.xml, 'application/xml', 3600);
  await writer.put(index!.name, index!.xml, 'application/xml', 600);
  return files.map((f) => ({ name: f.name, urls: f.urls }));
}
