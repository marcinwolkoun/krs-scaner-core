/**
 * Ochrona wrażliwych danych: rozpoznawanie numeru PESEL i czyszczenie logów.
 * Logi Actions tego repozytorium są publiczne, a błąd bazy albo ostrzeżenie może cytować treść z rejestru.
 */
const WEIGHTS = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3];
export function isPesel(p: string): boolean {
  if (!/^\d{11}$/.test(p)) return false;
  const month = Number(p.slice(2, 4)) % 20, day = Number(p.slice(4, 6));
  const sum = WEIGHTS.reduce((s, w, i) => s + w * Number(p[i]), 0);
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 && (10 - (sum % 10)) % 10 === Number(p[10]);
}
/** Liczba numerów PESEL w tekście; cyfry w środku dłuższego numeru, UUID albo skrótu się nie liczą. */
export const countPesel = (text: string): number => (text.match(/(?<![0-9A-Za-z-])\d{11}(?![0-9A-Za-z-])/g) ?? []).filter(isPesel).length;

/** W logu każdy ciąg dokładnie 11 cyfr (także ze spacjami lub kreskami) zastępuje znacznik, bez sprawdzania sumy kontrolnej. */
export const maskIds = (text: string): string => text.replace(/(?<![0-9A-Za-z.-])\d(?:[ -]?\d){10}(?![0-9A-Za-z-])/g, '[numer]');

let installed = false;
/** Czyści wszystko, co program wypisuje, i nie pozwala wypisać szczegółów błędu bazy (cytują cały wiersz). */
export function guardLogs(): void {
  if (installed) return;
  installed = true;
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream) as (...a: unknown[]) => boolean;
    stream.write = ((chunk: unknown, ...rest: unknown[]) => write(typeof chunk === 'string' ? maskIds(chunk) : chunk, ...rest)) as typeof stream.write;
  }
  const fatal = (e: unknown) => {
    process.stderr.write(`${e instanceof Error ? e.stack ?? e.message : 'Nieznany błąd'}\n`, () => process.exit(1));
  };
  process.on('uncaughtException', fatal);
  process.on('unhandledRejection', fatal);
}
