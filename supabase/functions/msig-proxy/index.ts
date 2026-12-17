// Pośrednik do archiwum MSiG dla workflow "Gastronomia z archiwum MSiG".
// Serwer MSiG jest bardzo wolny dla runnerów GitHuba (USA): transfer numeru (kilka MB) trwa
// kilkadziesiąt minut albo się zawiesza. Z Frankfurtu (Supabase) trwa kilkanaście sekund.
// Funkcja pobiera tylko PDF numeru MSiG o podanym id (nic innego) i przekazuje go dalej.
// Dostęp: nagłówek x-proxy-key = sekret 'msig_proxy_key' z Vault (wydaje go etl-credentials po OIDC).
import postgres from 'npm:postgres@3.4.5';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { prepare: false, max: 1, idle_timeout: 10 });
let cachedKey: string | null = null;

Deno.serve(async (req) => {
  const id = new URL(req.url).searchParams.get('id') ?? '';
  if (req.method !== 'GET' || !/^\d{1,7}$/.test(id)) return new Response('bad request', { status: 400 });
  if (!cachedKey) {
    const [row] = await sql<{ v: string }[]>`select decrypted_secret as v from vault.decrypted_secrets where name = 'msig_proxy_key'`;
    cachedKey = row?.v ?? null;
  }
  const given = req.headers.get('x-proxy-key') ?? '';
  if (!cachedKey || given.length !== cachedKey.length || given !== cachedKey) return new Response('forbidden', { status: 403 });
  const upstream = await fetch(`https://wyszukiwarka-msig.ms.gov.pl/api/Monitor/Download?id=${id}&fileId=true`, {
    signal: AbortSignal.timeout(120_000),
    headers: { 'user-agent': 'KRS-Scaner-ETL/1.0 (+portal analityczny; dane publiczne MSiG)' },
  });
  if (!upstream.ok) return new Response(`upstream ${upstream.status}`, { status: 502 });
  // Całość w pamięci (numer to kilka MB): przekazywanie strumieniowe urywało się po zakończeniu handlera.
  const pdf = new Uint8Array(await upstream.arrayBuffer());
  return new Response(pdf, { headers: { 'content-type': 'application/pdf', 'content-length': String(pdf.length) } });
});
