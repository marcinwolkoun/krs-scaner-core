// Dwie publiczne listy urzędowe pobierane przez serwer portalu, bez komputera właściciela:
//   ?lista=knf      – ostrzeżenia publiczne KNF,
//   ?lista=sankcje  – polska lista sankcyjna MSWiA.
// Funkcja pobiera jedną, stałą stronę (nic innego), od razu ją przetwarza i oddaje tylko numery KRS/NIP, rodzaj sprawy
// i daty: bez nazw, osób i treści wpisów. Przedstawia się nagłówkiem User-Agent, przed pobraniem czyta robots.txt
// i zatrzymuje się, gdy urząd nie pozwala albo odmawia. Odmowy nie obchodzimy (żadnych pośredników ani ponowień).
// Wywołuje ją tylko workflow dotacje.yml z gałęzi main (token OIDC GitHuba), najwyżej raz na dobę dla każdej listy.
import { createRemoteJWKSet, jwtVerify } from 'npm:jose@5.9.6';
import { KNF_URL, parseKnfWarnings } from '../../../worker/src/knf/warnings.ts';
import { robotsAllow } from '../../../worker/src/listy/robots.ts';
import { parseSanctions, SANCTIONS_URL } from '../../../worker/src/sankcje/lista.ts';

const REPO = 'marcinwolkoun/krs-scaner-core';
const WORKFLOW = `${REPO}/.github/workflows/dotacje.yml@refs/heads/main`;
const jwks = createRemoteJWKSet(new URL('https://token.actions.githubusercontent.com/.well-known/jwks'));
const AGENT = 'KRS-Scaner';
const headers = { 'user-agent': `${AGENT}/0.1 (+public-registry-analytics)`, accept: 'text/html' };

const LISTS: Record<string, { url: string; parse: (html: string) => object }> = {
  knf: { url: KNF_URL, parse: parseKnfWarnings },
  sankcje: { url: SANCTIONS_URL, parse: parseSanctions },
};

const fail = (status: number, error: string) => Response.json({ error }, { status });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return fail(405, 'method');
  try {
    const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { payload } = await jwtVerify(token, jwks, { issuer: 'https://token.actions.githubusercontent.com', audience: 'krs-scaner-etl' });
    if (payload.repository !== REPO || payload.ref !== 'refs/heads/main' || payload.workflow_ref !== WORKFLOW) return fail(403, 'forbidden');
  } catch {
    return fail(403, 'forbidden');
  }
  const list = LISTS[new URL(req.url).searchParams.get('lista') ?? ''];
  if (!list) return fail(400, 'bad request');
  try {
    const robots = await fetch(new URL('/robots.txt', list.url), { headers, signal: AbortSignal.timeout(30_000) });
    // 404 = urząd nie ma ograniczeń; każda inna odmowa zatrzymuje pobieranie
    if (!robots.ok && robots.status !== 404) return fail(502, `robots.txt: kod ${robots.status}`);
    if (robots.ok && !robotsAllow(await robots.text(), AGENT, new URL(list.url).pathname)) return fail(502, 'robots.txt nie pozwala na tę stronę');
    const res = await fetch(list.url, { headers, signal: AbortSignal.timeout(90_000) });
    if (!res.ok) return fail(502, `kod ${res.status}`);
    const body = await res.text();
    return Response.json({ source: list.url, fetchedAt: new Date().toISOString(), bytes: body.length, ...list.parse(body) });
  } catch (e) {
    return fail(502, `brak odpowiedzi: ${(e as Error).message}`.slice(0, 300));
  }
});
