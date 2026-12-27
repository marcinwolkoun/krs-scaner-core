import { describe, expect, it } from 'vitest';
import { robotsAllow } from '../src/listy/robots.js';

describe('robots.txt', () => {
  const txt = 'User-agent: Zly\nDisallow: /\n\nUser-agent: *\nDisallow: /admin\nDisallow: /web/*/szukaj\nAllow: /admin/publiczne\nDisallow: /*.pdf$ # pliki\n';
  it('stosuje grupę ogólną i najdłuższą regułę', () => {
    expect(robotsAllow(txt, 'KRS-Scaner', '/web/mswia/lista')).toBe(true);
    expect(robotsAllow(txt, 'KRS-Scaner', '/admin/x')).toBe(false);
    expect(robotsAllow(txt, 'KRS-Scaner', '/admin/publiczne/1')).toBe(true);
    expect(robotsAllow(txt, 'KRS-Scaner', '/web/mswia/szukaj')).toBe(false);
    expect(robotsAllow(txt, 'KRS-Scaner', '/a.pdf')).toBe(false);
    expect(robotsAllow(txt, 'KRS-Scaner', '/a.pdf.html')).toBe(true);
  });
  it('grupa z naszą nazwą ma pierwszeństwo', () => {
    expect(robotsAllow(`${txt}\nUser-agent: krs-scaner\nDisallow: /web`, 'KRS-Scaner', '/web/mswia/lista')).toBe(false);
    expect(robotsAllow(txt, 'Zly', '/')).toBe(false);
  });
  it('pusty Disallow niczego nie zabrania', () => expect(robotsAllow('User-agent: *\nDisallow:', 'KRS-Scaner', '/x')).toBe(true));
});
