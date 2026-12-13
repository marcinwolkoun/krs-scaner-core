/**
 * Generuje mapy strony z bazy i zapisuje je w Supabase Storage (bucket 'seo')
 * albo, z --out <katalog>, na dysk.
 *   SITE_URL=https://krsscaner.pl npm run seo:sitemaps
 * Aplikacja (TanStack Start) serwuje /sitemap.xml jako przekierowanie albo
 * proxy do sitemap-index.xml w Storage.
 */
import { connect } from '../loaders/db.js';
import { publishSitemaps } from '../seo/publish.js';
import { LocalDirWriter, SupabaseStorageWriter } from '../seo/storage.js';

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const baseUrl = process.env.SITE_URL ?? 'https://krsscaner.pl';
const publicPrefix = process.env.SITEMAP_PUBLIC_PREFIX ?? `${baseUrl}/sitemaps`;
const writer = outIdx >= 0
  ? new LocalDirWriter(args[outIdx + 1] ?? './sitemaps')
  : new SupabaseStorageWriter(required('SUPABASE_URL'), required('SUPABASE_SERVICE_ROLE_KEY'), process.env.SITEMAP_BUCKET ?? 'seo');

const sql = connect();
console.table(await publishSitemaps(sql, writer, { baseUrl, publicPrefix }));
await sql.end();

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Brak zmiennej ${name}`);
  return v;
}
