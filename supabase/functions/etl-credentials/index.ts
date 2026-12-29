// Krótkotrwały dostęp do bazy dla codziennego workflow GitHub Actions (bez stałych sekretów).
// 1. Workflow przesyła token OIDC GitHuba (audience "krs-scaner-etl").
// 2. Funkcja sprawdza podpis (JWKS GitHuba) i że token wydano dla repozytorium
//    marcinwolkoun/krs-scaner-core, gałęzi main i jednego z workflow ETL (daily.yml, msig-gastro.yml, crbr.yml, dotacje.yml, bzp.yml).
// 3. Tworzy rolę etl_run_<run_id> (członek etl_worker, te same uprawnienia) z losowym hasłem
//    ważnym 2 godziny i zwraca je tylko temu wywołaniu. Osobna rola na przebieg, bo pooler
//    Supabase (Supavisor) zapamiętuje hasło roli i zmiana hasła tej samej roli blokuje logowanie.
//    Przy każdym wydaniu usuwane są role etl_run_* po terminie ważności.
// 4. Zwraca też sekret PERSON_ID_PEPPER (HMAC numerów PESEL z archiwum MSiG). Sekret leży w Supabase
//    Vault (nazwa person_id_pepper); funkcja tworzy go losowo przy pierwszym użyciu, więc nikt go nie
//    zna ani nie wpisuje. Role ETL nie mają dostępu do Vault. Utrata sekretu = nowe HMAC nie pasują do starych.
// 5. Zwraca też klucz funkcji msig-proxy (Vault 'msig_proxy_key', tworzony losowo przy pierwszym użyciu).
//    Sekrety z punktów 4–5 dostają tylko workflow, które ich używają (daily.yml, msig-gastro.yml, crbr.yml).
// Każde wydanie zapisuje się w etl.run (job "credentials.issue"), bez hasła i bez sekretu.
// Wyłączenie: alter role etl_worker nologin; (funkcja wtedy odmawia), albo usunięcie tej funkcji.
import postgres from 'npm:postgres@3.4.5';
import { createRemoteJWKSet, jwtVerify } from 'npm:jose@5.9.6';

const REPO = 'marcinwolkoun/krs-scaner-core';
const ref = (f: string) => `${REPO}/.github/workflows/${f}@refs/heads/main`;
const SECRET_WORKFLOWS = ['daily.yml', 'msig-gastro.yml', 'crbr.yml'].map(ref);
const WORKFLOWS = [...SECRET_WORKFLOWS, ref('dotacje.yml'), ref('bzp.yml')];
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
  const [{ enabled }] = await sql<[{ enabled: boolean }]>`select rolcanlogin as enabled from pg_roles where rolname = 'etl_worker'`;
  if (!enabled) return new Response('disabled', { status: 403 });
  const runId = String(claims.run_id ?? '');
  if (!/^\d{1,20}$/.test(runId)) return new Response('forbidden', { status: 403 });
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const password = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join(''); // tylko [0-9a-f]
  const validUntil = new Date(Date.now() + VALID_MS).toISOString();
  const user = `etl_run_${runId}_${Date.now().toString(36)}`; // tylko [a-z0-9_]
  // Sprzątanie ról po terminie (nie posiadają obiektów; drop owned na wszelki wypadek).
  const expired = await sql<{ rolname: string }[]>`select rolname from pg_roles
    where rolname like 'etl\_run\_%' and rolvaliduntil < now() - interval '10 minutes'`;
  for (const { rolname } of expired) {
    if (!/^etl_run_[a-z0-9_]+$/.test(rolname)) continue;
    try { await sql.unsafe(`drop owned by ${rolname}`); await sql.unsafe(`drop role ${rolname}`); } catch { /* np. otwarte połączenie */ }
  }
  await sql.unsafe(`create role ${user} login bypassrls connection limit 10 password '${password}' valid until '${validUntil}' in role etl_worker`);
  await sql`insert into etl.run (job, finished_at, status, stats)
    values ('credentials.issue', now(), 'ok', ${sql.json({ user, workflow: claims.workflow, run_id: claims.run_id, sha: claims.sha, event: claims.event_name, valid_until: validUntil })})`;
  const base = { user, password, database: 'postgres', project_ref: 'ixrapiqmhugbofurfvzg', valid_until: validUntil };
  if (!SECRET_WORKFLOWS.includes(String(claims.workflow_ref))) return Response.json(base);
  const pepper = await vaultSecret('person_id_pepper', 'HMAC PESEL z archiwum MSiG (KRS Scaner)');
  const msigProxyKey = await vaultSecret('msig_proxy_key', 'Klucz funkcji msig-proxy (KRS Scaner)');
  return Response.json({ ...base, pepper, msig_proxy_key: msigProxyKey });
});

async function vaultSecret(name: string, description: string): Promise<string> {
  const read = () => sql<{ v: string }[]>`select decrypted_secret as v from vault.decrypted_secrets where name = ${name}`;
  const [hit] = await read();
  if (hit) return hit.v;
  const fresh = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
  try {
    await sql`select vault.create_secret(${fresh}, ${name}, ${description})`;
  } catch { /* równoległe utworzenie: bierzemy istniejący */ }
  const [row] = await read();
  return row!.v;
}
