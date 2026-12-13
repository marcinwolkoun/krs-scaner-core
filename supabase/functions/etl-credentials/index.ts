// Krótkotrwały dostęp do bazy dla codziennego workflow GitHub Actions (bez stałych sekretów).
// 1. Workflow przesyła token OIDC GitHuba (audience "krs-scaner-etl").
// 2. Funkcja sprawdza podpis (JWKS GitHuba) i że token wydano dla repozytorium
//    marcinwolkoun/krs-scaner-core, gałęzi main i jednego z workflow ETL (daily.yml, msig-gastro.yml).
// 3. Ustawia roli etl_worker losowe hasło ważne 2 godziny i zwraca je tylko temu wywołaniu.
// Każde wydanie zapisuje się w etl.run (job "credentials.issue"), bez hasła.
// Wyłączenie: alter role etl_worker nologin; (albo usunięcie tej funkcji).
import postgres from 'npm:postgres@3.4.5';
import { createRemoteJWKSet, jwtVerify } from 'npm:jose@5.9.6';

const REPO = 'marcinwolkoun/krs-scaner-core';
const WORKFLOWS = ['daily.yml', 'msig-gastro.yml'].map((f) => `${REPO}/.github/workflows/${f}@refs/heads/main`);
const AUDIENCE = 'krs-scaner-etl';
const VALID_MS = 2 * 60 * 60 * 1000;

const jwks = createRemoteJWKSet(new URL('https://token.actions.githubusercontent.com/.well-known/jwks'));
const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { prepare: false, max: 1, idle_timeout: 10 });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('method', { status: 405 });
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  let claims: Record<string, unknown>;
  try {
    ({ payload: claims } = await jwtVerify(token, jwks, { issuer: 'https://token.actions.githubusercontent.com', audience: AUDIENCE }));
  } catch {
    return new Response('forbidden', { status: 403 });
  }
  if (claims.repository !== REPO || claims.ref !== 'refs/heads/main' || !WORKFLOWS.includes(String(claims.workflow_ref))) {
    return new Response('forbidden', { status: 403 });
  }
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const password = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join(''); // tylko [0-9a-f]
  const validUntil = new Date(Date.now() + VALID_MS).toISOString();
  await sql.unsafe(`alter role etl_worker with login password '${password}' valid until '${validUntil}'`);
  await sql`insert into etl.run (job, finished_at, status, stats)
    values ('credentials.issue', now(), 'ok', ${sql.json({ workflow: claims.workflow, run_id: claims.run_id, sha: claims.sha, event: claims.event_name, valid_until: validUntil })})`;
  return Response.json({ user: 'etl_worker', password, database: 'postgres', project_ref: 'ixrapiqmhugbofurfvzg', valid_until: validUntil });
});
