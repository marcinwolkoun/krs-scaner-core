import { describe, expect, it } from 'vitest';
import { buildSitemaps } from '../src/seo/sitemap.js';

const opts = { baseUrl: 'https://krsscaner.pl/', publicPrefix: 'https://krsscaner.pl/sitemaps' };

describe('buildSitemaps', () => {
  it('buduje indeks i pliki per typ z lastmod', () => {
    const files = buildSitemaps([
      { kind: 'spolki', path: '/spolka/0000635012/allegro-sp-z-o-o', lastmod: '2026-12-01T10:00:00Z' },
      { kind: 'pkd', path: '/pkd/62.01.Z/dzialalnosc-zwiazana-z-oprogramowaniem', lastmod: new Date('2026-12-02T00:00:00Z') },
    ], opts);
    expect(files.map((f) => f.name)).toEqual(['sitemap-index.xml', 'sitemap-pkd-1.xml', 'sitemap-spolki-1.xml']);
    expect(files[2]!.xml).toContain('<loc>https://krsscaner.pl/spolka/0000635012/allegro-sp-z-o-o</loc><lastmod>2026-12-01T10:00:00+00:00</lastmod>');
    expect(files[0]!.xml).toContain('<loc>https://krsscaner.pl/sitemaps/sitemap-spolki-1.xml</loc><lastmod>2026-12-01T10:00:00+00:00</lastmod>');
  });

  it('dzieli na pliki po limicie adresów', () => {
    const entries = Array.from({ length: 5 }, (_, i) => ({ kind: 'spolki', path: `/spolka/${i}/x`, lastmod: null }));
    const files = buildSitemaps(entries, { ...opts, maxUrls: 2 });
    expect(files.filter((f) => f.name.startsWith('sitemap-spolki')).map((f) => f.urls)).toEqual([2, 2, 1]);
  });

  it('escapuje znaki XML i odrzuca niepoprawne ścieżki', () => {
    const [, f] = buildSitemaps([{ kind: 'x', path: "/a?b=1&c='2'", lastmod: null }], opts);
    expect(f!.xml).toContain('/a?b=1&amp;c=&apos;2&apos;');
    expect(() => buildSitemaps([{ kind: 'x', path: 'bez-ukosnika', lastmod: null }], opts)).toThrow();
  });
});
