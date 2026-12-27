/** Skąd wziąć listę urzędową: najpierw serwer portalu, a gdy zawiedzie, plik z gałęzi (wysyła go komputer). */
import { httpGet } from '../connectors/core/http.js';
import { fetchPublicList } from './serwer.js';

/** Urząd pytamy najwyżej raz na dobę, choć workflow działa dwa razy dziennie. */
const MIN_AGE_MS = 20 * 3_600_000;

/** null = lista w bazie jest świeża, nie ma czego pobierać. */
export async function readList<T>(list: 'knf' | 'sankcje', loadedAt: Date | null, parse: (raw: string) => T, fileUrl: string): Promise<{ data: T; via: 'serwer' | 'plik' } | null> {
  if (process.env.LISTY_WYMUS !== 'true' && loadedAt && Date.now() - loadedAt.getTime() < MIN_AGE_MS) return null;
  try {
    return { data: parse(await fetchPublicList(list)), via: 'serwer' };
  } catch (e) {
    console.log(`::warning::Lista ${list} z serwera portalu: ${(e as Error).message}`);
    return { data: parse(new TextDecoder().decode((await httpGet(fileUrl, { timeoutMs: 60_000 })).body)), via: 'plik' };
  }
}
