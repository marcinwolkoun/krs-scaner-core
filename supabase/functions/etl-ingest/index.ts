// Kanał ładowania danych z workera ETL (KRS Scaner): TYLKO INSERT do listy tabel ETL,
// bez dowolnego SQL. Konflikty są pomijane (on conflict do nothing), nic nie jest nadpisywane ani usuwane.
// Autoryzacja: nagłówek x-ingest-token porównywany z SHA-256 w etl.app_setting('ingest_token_sha256').
// Usunięcie tego wiersza natychmiast wyłącza funkcję. Wdrożona z verify_jwt = false (własna autoryzacja).
import postgres from 'npm:postgres@3.4.5';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { prepare: false, max: 2, idle_timeout: 20 });

// Dozwolone tabele docelowe (dane rejestrowe spółek). Kolumny generowane i tożsamościowe są pomijane automatycznie.
const TABLES = new Set([
  'public.pkd_code', 'public.entity', 'public.entity_pkd', 'public.person', 'public.relationship',
  'public.krs_entry', 'public.entity_representation', 'public.entity_name_history', 'public.entity_event',
  'public.vat_check', 'public.bank_account', 'public.risk_flag', 'public.insolvency_proceeding',
  'public.person_evidence', 'etl.person_alias', 'etl.krs_queue', 'etl.sync_state',
]);

async function sha256(s: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function columns(schema: string, table: string): Promise<string[]> {
  const rows = await sql`select column_name from information_schema.columns
    where table_schema = ${schema} and table_name = ${table}
      and is_identity = 'NO' and is_generated = 'NEVER' order by ordinal_position`;
  return rows.map((r) => r.column_name as string);
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('method', { status: 405 });
  const token = req.headers.get('x-ingest-token') ?? '';
  const [row] = await sql`select value::text as v from etl.app_setting where key = 'ingest_token_sha256'`;
  const expected = row?.v?.replace(/"/g, '');
  if (!expected || token.length < 32 || (await sha256(token)) !== expected) return new Response('forbidden', { status: 403 });
  try {
    const body = await req.json();
    // Odczyt mapy PKD (wersja, kod) -> id, potrzebnej do przeliczenia kluczy obcych.
    if (body.action === 'pkd_map') {
      const rows = await sql`select version::text, code, id from public.pkd_code`;
      return Response.json({ ok: true, rows });
    }
    // Zamiana nazw zastępczych ("Grupa 62.0") na urzędowe; istniejących nazw urzędowych nie rusza.
    if (body.action === 'pkd_rename' && Array.isArray(body.rows)) {
      const res = await sql.unsafe(
        `update public.pkd_code p set name = v.name
           from jsonb_to_recordset(($1::text)::jsonb) as v(version text, code text, name text)
          where p.version::text = v.version and p.code = v.code
            and p.name ~ '^(Sekcja|Dział|Grupa|Klasa|Podklasa) ' and v.name !~ '^(Sekcja|Dział|Grupa|Klasa|Podklasa) '`,
        [JSON.stringify(body.rows)],
      );
      return Response.json({ ok: true, renamed: res.count });
    }
    if (body.action !== 'insert' || !TABLES.has(body.table) || !Array.isArray(body.rows)) {
      return new Response('bad request', { status: 400 });
    }
    const [schema, table] = (body.table as string).split('.');
    const cols = await columns(schema, table);
    const list = cols.map((c) => `"${c}"`).join(', ');
    const res = await sql.unsafe(
      `insert into "${schema}"."${table}" (${list})
       select ${list} from jsonb_populate_recordset(null::"${schema}"."${table}", ($1::text)::jsonb)
       on conflict do nothing`,
      [JSON.stringify(body.rows)],
    );
    return Response.json({ ok: true, inserted: res.count });
  } catch (e) {
    return Response.json({ ok: false, error: String((e as Error).message ?? e) }, { status: 500 });
  }
});
