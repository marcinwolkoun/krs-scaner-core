/**
 * Mapy strony (sitemaps.org 0.9): jeden indeks + pliki per typ strony,
 * maks. 50 000 adresów i 50 MB na plik (limit Google). lastmod z dat zmian
 * w bazie, więc Google wraca tylko do kart, które się zmieniły.
 */
export interface SitemapEntry { kind: string; path: string; lastmod: Date | string | null }
export interface SitemapFile { name: string; xml: string; urls: number }

export const MAX_URLS_PER_FILE = 50_000;
const MAX_BYTES = 50 * 1024 * 1024;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const iso = (d: Date | string | null) => (d ? new Date(d).toISOString().replace(/\.\d{3}Z$/, '+00:00') : null);

function urlset(baseUrl: string, entries: SitemapEntry[]): string {
  const body = entries.map((e) => {
    const lm = iso(e.lastmod);
    return `<url><loc>${esc(baseUrl + encodeURI(e.path))}</loc>${lm ? `<lastmod>${lm}</lastmod>` : ''}</url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body.join('\n')}\n</urlset>\n`;
}

/**
 * @param baseUrl np. 'https://krsscaner.pl' (bez końcowego ukośnika)
 * @param publicPrefix adres, pod którym aplikacja serwuje pliki map, np. 'https://krsscaner.pl/sitemaps'
 */
export function buildSitemaps(entries: SitemapEntry[], opts: { baseUrl: string; publicPrefix: string; maxUrls?: number; now?: Date }): SitemapFile[] {
  const baseUrl = opts.baseUrl.replace(/\/$/, '');
  const max = Math.min(opts.maxUrls ?? MAX_URLS_PER_FILE, MAX_URLS_PER_FILE);
  const byKind = new Map<string, SitemapEntry[]>();
  for (const e of entries) {
    if (!/^\/[^\s]*$/.test(e.path)) throw new Error(`Niepoprawna ścieżka w mapie strony: ${e.path}`);
    (byKind.get(e.kind) ?? byKind.set(e.kind, []).get(e.kind)!).push(e);
  }
  const files: SitemapFile[] = [];
  for (const [kind, list] of [...byKind.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    list.sort((a, b) => a.path.localeCompare(b.path)); // stabilna kolejność = stabilne pliki
    for (let i = 0, part = 1; i < list.length; i += max, part++) {
      const chunk = list.slice(i, i + max);
      const xml = urlset(baseUrl, chunk);
      if (Buffer.byteLength(xml) > MAX_BYTES) throw new Error(`Plik mapy ${kind}-${part} przekracza 50 MB; zmniejsz maxUrls`);
      files.push({ name: `sitemap-${kind}-${part}.xml`, xml, urls: chunk.length });
    }
  }
  const lastmodOf = (f: SitemapFile) => {
    const kind = f.name.replace(/^sitemap-/, '').replace(/-\d+\.xml$/, '');
    const dates = (byKind.get(kind) ?? []).map((e) => (e.lastmod ? new Date(e.lastmod).getTime() : 0));
    return dates.length ? new Date(Math.max(...dates)) : (opts.now ?? new Date());
  };
  const prefix = opts.publicPrefix.replace(/\/$/, '');
  const index = `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${files
    .map((f) => `<sitemap><loc>${esc(`${prefix}/${f.name}`)}</loc><lastmod>${iso(lastmodOf(f))}</lastmod></sitemap>`)
    .join('\n')}\n</sitemapindex>\n`;
  return [{ name: 'sitemap-index.xml', xml: index, urls: files.length }, ...files];
}
