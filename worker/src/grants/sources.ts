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

export async function fetchWithRetry(url: string, init: RequestInit = {}, tries = 3): Promise<Response> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { ...init, headers: { 'user-agent': UA, ...init.headers }, signal: init.signal ?? AbortSignal.timeout(10 * 60_000) });
      if (res.ok) return res;
      last = new Error(`${url}: HTTP ${res.status}`);
      if (res.status < 500 && res.status !== 429) break;
    } catch (e) { last = e; }
    await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
  }
  throw last instanceof Error ? last : new Error(String(last));
}

/** Najnowszy plik danego rodzaju (wg daty publikacji w bibliotece mediów). */
export async function latestFile(kind: SourceKind): Promise<MediaFile | null> {
  const p = PATTERNS[kind];
  const qs = new URLSearchParams({ search: p.search, per_page: '50', orderby: 'date', order: 'desc', _fields: 'date,source_url,media_details' });
  const res = await fetchWithRetry(`${PORTAL}/wp-json/wp/v2/media?${qs}`, { signal: AbortSignal.timeout(60_000) });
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
    const res = await fetchWithRetry(`${PORTAL}${page}?page_number=${n}`, { signal: AbortSignal.timeout(60_000) });
    const items = parseScheduleList(await res.text());
    const before = out.size;
    for (const it of items) out.set(it.url, { ...it, url: new URL(it.url, PORTAL).href });
    if (!items.length || out.size === before) break;
  }
  return [...out.values()];
}

/**
 * Lista projektów 2014–2020: MFiPR publikuje ją na gov.pl jako stronę „Lista projektów realizowanych z Funduszy
 * Europejskich 2014-2020 – <dzień> <miesiąc> <rok> roku” z załącznikiem. Szukamy najnowszej strony po adresie
 * (ostatni dzień miesiąca, do 24 miesięcy wstecz) albo bierzemy adres z GRANTS_2014_PAGE.
 */
const GOV = 'https://www.gov.pl';
const MONTHS_GEN = ['stycznia', 'lutego', 'marca', 'kwietnia', 'maja', 'czerwca', 'lipca', 'sierpnia', 'wrzesnia', 'pazdziernika', 'listopada', 'grudnia'];

export function list2014PageCandidates(now = new Date()): string[] {
  const out: string[] = [];
  for (let k = 0; k < 24; k++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - k + 1, 0));
    out.push(`${GOV}/web/fundusze-regiony/lista-projektow-realizowanych-z-funduszy-europejskich-2014-2020---${d.getUTCDate()}-${MONTHS_GEN[d.getUTCMonth()]}-${d.getUTCFullYear()}-roku`);
  }
  return out;
}

/** Załączniki strony gov.pl: /attachment/<uuid> z opisem obok (nazwa pliku, typ, rozmiar). */
export function govAttachments(html: string): { url: string; text: string; bytes: number }[] {
  const out = new Map<string, { url: string; text: string; bytes: number }>();
  for (const m of html.matchAll(/href="(?:https?:\/\/(?:www\.)?gov\.pl)?(\/attachment\/[0-9a-f-]{36})[^"]*"/gi)) {
    const after = html.slice(m.index! + m[0].length, m.index! + 800);
    const text = after.slice(after.indexOf('>') + 1).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const size = /(\d+(?:[.,]\d+)?)\s*(GB|MB|KB)/i.exec(text);
    const bytes = size ? Number(size[1]!.replace(',', '.')) * ({ gb: 1e9, mb: 1e6, kb: 1e3 } as Record<string, number>)[size[2]!.toLowerCase()]! : 0;
    if (!out.has(m[1]!)) out.set(m[1]!, { url: GOV + m[1], text: text.slice(0, 200), bytes });
  }
  return [...out.values()];
}

/** Ostatnie próby wyszukania strony (liczby i kody HTTP, do statystyk przebiegu). */
export const search2014Log: string[] = [];

export async function latest2014File(): Promise<{ page: string; url: string; date: string } | null> {
  const pages = process.env.GRANTS_2014_PAGE ? [process.env.GRANTS_2014_PAGE] : list2014PageCandidates();
  for (const page of pages) {
    const res = await fetch(page, { headers: { 'user-agent': UA, accept: 'text/html' }, signal: AbortSignal.timeout(60_000) }).catch((e: Error & { cause?: { code?: string; message?: string } }) => ({ ok: false, status: `${e.name}:${e.cause?.code ?? e.cause?.message?.slice(0, 60) ?? ''}` } as const));
    const tag = page.split('---')[1] ?? page;
    if (!res.ok) { search2014Log.push(`${tag}:${res.status}`); continue; }
    const html = await (res as Response).text();
    const all = govAttachments(html).sort((a, b) => b.bytes - a.bytes);
    search2014Log.push(`${tag}:200:${html.length}B:${all.length}zał`);
    const data = all.filter((f) => /xlsx|csv|zip/i.test(f.text));
    const files = data.length ? data : all;
    if (!files.length) continue;
    const m = /---(\d+)-([a-z]+)-(\d{4})-roku$/.exec(page);
    const date = m ? `${m[3]}-${String(MONTHS_GEN.indexOf(m[2]!) + 1).padStart(2, '0')}-${m[1]!.padStart(2, '0')}` : new Date().toISOString().slice(0, 10);
    return { page, url: files[0]!.url, date };
  }
  return null;
}
