// Pośrednik do archiwum MSiG dla workflow "Gastronomia z archiwum MSiG".
// Serwer MSiG jest bardzo wolny dla runnerów GitHuba (USA): transfer numeru (kilka MB) trwa
// kilkadziesiąt minut albo się zawiesza. Z Frankfurtu (Supabase) trwa kilkanaście sekund.
// Funkcja pobiera tylko PDF numeru MSiG o podanym id (nic innego) i przekazuje go dalej.
// Od 25.12 także biała lista VAT (?wl=/search/nips/...?date=...): z runnerów GitHuba wl-api.mf.gov.pl
// odpowiada "fetch failed". Dozwolone tylko zapytania o listę NIP na datę.
// Dostęp: nagłówek x-proxy-key = sekret 'msig_proxy_key' z Vault (wydaje go etl-credentials po OIDC).
import postgres from 'npm:postgres@3.4.5';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { prepare: false, max: 1, idle_timeout: 10 });
let cachedKey: string | null = null;

Deno.serve(async (req) => {
  const params = new URL(req.url).searchParams;
  const id = params.get('id') ?? '';
  const wl = params.get('wl') ?? '';
  const wlOk = /^\/search\/nips?\/\d{10}(,\d{10}){0,29}\?date=\d{4}-\d{2}-\d{2}$/.test(wl);
  if (req.method !== 'GET' || !(/^\d{1,7}$/.test(id) || wlOk)) return new Response('bad request', { status: 400 });
  if (!cachedKey) {
    const [row] = await sql<{ v: string }[]>`select decrypted_secret as v from vault.decrypted_secrets where name = 'msig_proxy_key'`;
    cachedKey = row?.v ?? null;
  }
  const given = req.headers.get('x-proxy-key') ?? '';
  if (!cachedKey || given.length !== cachedKey.length || given !== cachedKey) return new Response('forbidden', { status: 403 });
  if (wlOk) {
    const r = await fetch(`https://wl-api.mf.gov.pl/api${wl}`, {
      signal: AbortSignal.timeout(30_000),
      headers: { 'user-agent': 'KRS-Scaner/0.1 (+public-registry-analytics)', accept: 'application/json' },
    });
    // Status przekazywany dalej (np. 429 z limitem), żeby konektor po stronie runnera zachował się jak przy połączeniu bezpośrednim.
    return new Response(await r.arrayBuffer(), { status: r.status, headers: { 'content-type': r.headers.get('content-type') ?? 'application/json', ...(r.headers.get('retry-after') ? { 'retry-after': r.headers.get('retry-after')! } : {}) } });
  }
  const upstream = await fetch(`https://wyszukiwarka-msig.ms.gov.pl/api/Monitor/Download?id=${id}&fileId=true`, {
    signal: AbortSignal.timeout(120_000),
    headers: { 'user-agent': 'KRS-Scaner-ETL/1.0 (+portal analityczny; dane publiczne MSiG)' },
  });
  if (!upstream.ok) return new Response(`upstream ${upstream.status}`, { status: 502 });
  // Całość w pamięci (numer to kilka MB): przekazywanie strumieniowe urywało się po zakończeniu handlera.
  const pdf = new Uint8Array(await upstream.arrayBuffer());
  return new Response(pdf, { headers: { 'content-type': 'application/pdf', 'content-length': String(pdf.length) } });
});
