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

export async function downloadIssue(id: number): Promise<Buffer> {
  const res = await fetch(`${BASE}/api/Monitor/Download?id=${id}&fileId=true`, { headers: { 'user-agent': USER_AGENT } });
  if (!res.ok) throw new Error(`MSiG Download ${id}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.subarray(0, 4).toString() !== '%PDF') throw new Error(`MSiG Download ${id}: odpowiedź nie jest PDF`);
  return buf;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
