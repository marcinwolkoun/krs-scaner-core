/** Wspólny klient HTTP konektorów: timeout, User-Agent, błędy z kodem statusu. */
export class HttpError extends Error {
  constructor(public status: number | 'network', message: string, public retryAfterMs?: number) { super(message); }
}

// tylko ASCII: polskie znaki w nagłówku powodują HTTP 400 w API KRS (sprawdzone 10.12.2026)
export const USER_AGENT = process.env.HTTP_USER_AGENT ?? 'KRS-Scaner/0.1 (+public-registry-analytics)';

export async function httpGet(url: string, opts: { timeoutMs?: number; accept?: string; signal?: AbortSignal; headers?: Record<string, string> } = {}): Promise<{ body: Uint8Array; contentType: string }> {
  const ctrl = AbortSignal.timeout(opts.timeoutMs ?? 20_000);
  const signal = opts.signal ? AbortSignal.any([ctrl, opts.signal]) : ctrl;
  let res: Response;
  try {
    res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: opts.accept ?? 'application/json', ...opts.headers }, signal });
  } catch (e) {
    const cause = (e as { cause?: { code?: string } }).cause?.code;
    throw new HttpError('network', `GET ${url}: ${(e as Error).message}${cause ? ` (${cause})` : ''}`);
  }
  if (!res.ok) {
    const ra = Number(res.headers.get('retry-after'));
    throw new HttpError(res.status, `GET ${url}: HTTP ${res.status}`, Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined);
  }
  return { body: new Uint8Array(await res.arrayBuffer()), contentType: res.headers.get('content-type') ?? 'application/octet-stream' };
}
