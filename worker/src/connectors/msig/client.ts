/**
 * Archiwum Monitora Sądowego i Gospodarczego (Ministerstwo Sprawiedliwości).
 * Strona https://wyszukiwarka-msig.ms.gov.pl/pobieranie-monitora/<rok> udostępnia
 * bezpłatnie wszystkie numery jako PDF. Korzystamy z tych samych publicznych
 * adresów co strona, powoli (domyślnie 1 plik na 3 s), bez obchodzenia czegokolwiek.
 */
import { USER_AGENT } from '../core/http.js';

const BASE = process.env.MSIG_BASE_URL ?? 'https://wyszukiwarka-msig.ms.gov.pl';

export interface MsigIssueMeta { id: number; number: string; date: string; sizeKb: number }

export async function listIssues(year: number): Promise<MsigIssueMeta[]> {
  const res = await fetch(`${BASE}/api/Monitor/GetFiles?year=${year}`, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' } });
  if (!res.ok) throw new Error(`MSiG GetFiles ${year}: HTTP ${res.status}`);
  const rows = (await res.json()) as { id: number; monitorNumber: string; date: string; dataLenght?: number }[];
  return rows.map((r) => ({ id: r.id, number: r.monitorNumber, date: r.date.slice(0, 10), sizeKb: r.dataLenght ?? 0 }));
}

export async function downloadIssue(id: number, attempts = 2): Promise<Buffer> {
  // Serwer MSiG potrafi zawiesić transfer bez zamykania połączenia: limit czasu i jedna ponowna próba.
  const timeoutMs = Number(process.env.MSIG_DOWNLOAD_TIMEOUT_MS ?? 8 * 60_000);
  for (let i = 1; ; i++) {
    try {
      // MSIG_PROXY_URL: pośrednik we Frankfurcie (funkcja msig-proxy), bo z runnerów GitHuba serwer MSiG jest bardzo wolny.
      const proxy = process.env.MSIG_PROXY_URL;
      const res = proxy
        ? await fetch(`${proxy}?id=${id}`, { headers: { 'x-proxy-key': process.env.MSIG_PROXY_KEY ?? '' }, signal: AbortSignal.timeout(timeoutMs) })
        : await fetch(`${BASE}/api/Monitor/Download?id=${id}&fileId=true`, {
          headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(timeoutMs),
        });
      if (!res.ok) throw new Error(`MSiG Download ${id}: HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.subarray(0, 4).toString() !== '%PDF') throw new Error(`MSiG Download ${id}: odpowiedź nie jest PDF`);
      return buf;
    } catch (e) {
      if (i >= attempts) throw e;
    }
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
