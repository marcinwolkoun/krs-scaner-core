/** Lista z funkcji public-lists (serwer portalu w Supabase). Token OIDC daje tylko workflow GitHub Actions. */
const FUNCTION_URL = 'https://ixrapiqmhugbofurfvzg.supabase.co/functions/v1/public-lists';

export async function fetchPublicList(list: 'knf' | 'sankcje'): Promise<string> {
  const { ACTIONS_ID_TOKEN_REQUEST_URL: url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: key } = process.env;
  if (!url || !key) throw new Error('brak tokenu GitHub Actions');
  const oidc = await fetch(`${url}&audience=krs-scaner-etl`, { headers: { authorization: `bearer ${key}` }, signal: AbortSignal.timeout(30_000) });
  if (!oidc.ok) throw new Error(`token GitHub Actions: kod ${oidc.status}`);
  const { value } = (await oidc.json()) as { value: string };
  const res = await fetch(`${FUNCTION_URL}?lista=${list}`, { method: 'POST', headers: { authorization: `Bearer ${value}` }, signal: AbortSignal.timeout(150_000) });
  const body = await res.text();
  if (!res.ok) throw new Error(`serwer portalu: ${body.slice(0, 300)}`);
  return body;
}
