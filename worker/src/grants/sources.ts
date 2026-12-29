/**
 * Gdzie MFiPR publikuje zestawienia: biblioteka mediów WordPressa portalu funduszeeuropejskie.gov.pl
 * (publiczne REST API /wp-json/wp/v2/media). Co miesiąc dochodzą nowe pliki (np. NABORY_Krajowe_Programy_grudzien_aktualizacja.xlsx),
 * więc bierzemy najnowszy plik pasujący do wzorca nazwy.
 */
export const PORTAL = 'https://funduszeeuropejskie.gov.pl';
const UA = 'KRS-Scaner-ETL/1.0 (+https://krs-scaner.marcinwolkoun.workers.dev/o-danych)';

export interface MediaFile { url: string; date: string; size: number | null }
export type SourceKind = 'national' | 'regional' | 'interreg' | 'projects';

const PATTERNS: Record<SourceKind, { search: string; file: RegExp; minSize?: number }> = {
  national: { search: 'nabory krajowe programy', file: /\/nabory_krajowe_programy[^/]*\.xlsx$/i },
  regional: { search: 'nabory programy regionalne', file: /\/nabory_programy_regionalne[^/]*\.xlsx$/i },
  interreg: { search: 'nabory interreg', file: /\/[^/]*nabory_tabela_interreg[^/]*\.xlsx$/i },
  // pełna lista (~150 MB); małe pliki o podobnej nazwie to wycinki pojedynczych programów
  projects: { search: 'Lista_projektow_FE_2021_2027', file: /\/lista_projektow_fe_2021_2027_[^/]*\.csv$/i, minSize: 20_000_000 },
};

/** Przerwy między próbami. Portal bywa kilka minut nieosiągalny z serwerów GitHuba (27.12.2026: „fetch failed” przez 90 s). */
const PAUSES_S = [5, 30, 90, 240];

/** Limit czasu liczy się od nowa w każdej próbie. */
export async function fetchWithRetry(url: string, timeoutMs = 10 * 60_000, pauses = PAUSES_S): Promise<Response> {
  let last: Error;
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok) return res;
      last = new Error(`${url}: HTTP ${res.status}`);
      if (res.status < 500 && res.status !== 429) throw Object.assign(last, { final: true });
    } catch (e) {
      if ((e as { final?: boolean }).final) throw e;
      const cause = (e as { cause?: { code?: string } }).cause?.code;
      last = new Error(`${new URL(url).host}: ${(e as Error).message}${cause ? ` (${cause})` : ''}`);
    }
    if (i >= pauses.length) throw last;
    await new Promise((r) => setTimeout(r, pauses[i]! * 1000));
  }
}

/** Najnowszy plik danego rodzaju (wg daty publikacji w bibliotece mediów). */
export async function latestFile(kind: SourceKind): Promise<MediaFile | null> {
  const p = PATTERNS[kind];
  const qs = new URLSearchParams({ search: p.search, per_page: '50', orderby: 'date', order: 'desc', _fields: 'date,source_url,media_details' });
  const res = await fetchWithRetry(`${PORTAL}/wp-json/wp/v2/media?${qs}`, 60_000);
  const items = (await res.json()) as { date: string; source_url: string; media_details?: { filesize?: number } }[];
  const hit = items
    .map((m) => ({ url: m.source_url, date: m.date, size: m.media_details?.filesize ?? null }))
    .filter((m) => p.file.test(m.url) && (!p.minSize || (m.size ?? 0) >= p.minSize))
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  return hit ?? null;
}

/** Wszystkie pozycje listy harmonogramów naborów (kilka stron po 10). */
export async function listScheduleFiles(page: string): Promise<{ title: string; url: string }[]> {
  const { parseScheduleList } = await import('./schedules.js');
  const out = new Map<string, { title: string; url: string }>();
  for (let n = 1; n <= 10; n++) {
    const res = await fetchWithRetry(`${PORTAL}${page}?page_number=${n}`, 60_000);
    const items = parseScheduleList(await res.text());
    const before = out.size;
    for (const it of items) out.set(it.url, { ...it, url: new URL(it.url, PORTAL).href });
    if (!items.length || out.size === before) break;
  }
  return [...out.values()];
}

/**
 * Projekty 2014–2020: otwarte dane Kohesio (Komisja Europejska, DG REGIO), plik dla Polski aktualizowany kilka razy w roku.
 * Lista MFiPR 2014–2020 jest tylko na gov.pl, który nie odpowiada serwerom GitHuba (ETIMEDOUT); Kohesio ma te same
 * projekty i dodatkowo NIP beneficjenta. Licencja: ponowne wykorzystanie dozwolone (decyzja Komisji 2011/833/UE).
 */
export const KOHESIO_2014 = 'https://kohesio.ec.europa.eu/api/data/object?id=data/projects-2014-2020/latest/PL-pp14-20-latest.csv';
