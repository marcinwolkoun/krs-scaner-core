/** Publiczne API BZP: ogłoszenia o wyniku z jednego dnia. Limit serwisu to 30 zapytań na minutę na adres. */
import type { BzpNotice } from './notices.js';

const API = 'https://ezamowienia.gov.pl/mo-board/api/v1/notice';
const UA = 'KRS-Scaner-ETL/1.0 (+https://krs-scaner.marcinwolkoun.workers.dev/o-danych)';
const PAGE = 100;
const GAP_MS = 2300;
let next = 0;

async function get(url: string): Promise<BzpNotice[]> {
  for (let i = 0; ; i++) {
    const wait = next - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    next = Date.now() + GAP_MS;
    let err: Error;
    try {
      const res = await fetch(url, { headers: { accept: 'application/json', 'user-agent': UA }, signal: AbortSignal.timeout(90_000) });
      if (res.ok) return (await res.json()) as BzpNotice[];
      err = new Error(`BZP: HTTP ${res.status}`);
      if (res.status < 500 && res.status !== 403 && res.status !== 429) throw Object.assign(err, { fatal: true });
    } catch (e) {
      if ((e as { fatal?: boolean }).fatal) throw e;
      err = e as Error;
    }
    if (i >= 3) throw err;
    next = Date.now() + 65_000 * (i + 1); // 403 = przekroczony limit na minutę
  }
}

/** Strony dnia po kolei (kursor SearchAfter = objectId ostatniego ogłoszenia). */
export async function* resultNotices(day: string): AsyncGenerator<BzpNotice[]> {
  let after = '';
  for (;;) {
    const qs = new URLSearchParams({ NoticeType: 'TenderResultNotice', PublicationDateFrom: `${day}T00:00:00`, PublicationDateTo: `${day}T23:59:59`, PageSize: String(PAGE), ...(after && { SearchAfter: after }) });
    const page = await get(`${API}?${qs}`);
    if (page.length) yield page;
    if (page.length < PAGE) return;
    // z kursorem API pomija PublicationDateTo i podaje dalej następny dzień; tamten dzień wczytuje się osobno
    if (page[page.length - 1]!.publicationDate.slice(0, 10) > day) return;
    const last = page[page.length - 1]!.objectId;
    if (last === after) throw new Error('BZP: kursor SearchAfter nie działa');
    after = last;
  }
}
