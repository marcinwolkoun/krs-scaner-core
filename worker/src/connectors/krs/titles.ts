/**
 * Rodzaj prokury ze stałej listy. W KRS to wolny tekst, w którym zdarzają się imiona, nazwiska i numery PESEL,
 * dlatego opisu nie zapisujemy. Ta sama lista: etl.safe_title w bazie (20261228234000_safe_free_text.sql).
 */
export function proxyKind(text: string | null): string | null {
  if (!text) return null;
  if (/oddziałow/i.test(text)) return 'PROKURA ODDZIAŁOWA';
  if (/łączn/i.test(text)) return /zarząd/i.test(text) ? 'PROKURA ŁĄCZNA Z CZŁONKIEM ZARZĄDU' : 'PROKURA ŁĄCZNA';
  if (/samoistn|oddzieln|samodzieln|jednoosobow/i.test(text)) return 'PROKURA SAMOISTNA';
  return 'PROKURA';
}

/** Nazwa funkcji bez opisów z numerami PESEL; nazwiska wyłapuje baza (etl.mentions_person). */
export const safeFunction = (text: string | null): string | null => (text && (/\d{6}|pesel/i.test(text) || text.length > 200) ? null : text);
