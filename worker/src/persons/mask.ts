/**
 * Dopasowanie pełnych danych osoby do maski z API KRS.
 * API KRS podaje pierwszą literę i gwiazdki w liczbie pozostałych liter,
 * np. 'KOWALSKI' -> 'K*******', a PESEL jako pierwszą cyfrę i gwiazdki.
 */
const up = (s: string) => s.normalize('NFC').toUpperCase().trim();
const parts = (s: string) => up(s).split(/[\s-]+/).filter(Boolean);

/** Czy jedno słowo pasuje do maski (pierwsza litera + długość). */
function wordMatches(mask: string, full: string): boolean {
  const m = [...mask], f = [...full];
  if (m.length !== f.length || m.length === 0) return false;
  return m.every((ch, i) => ch === '*' || ch === f[i]);
}

/** Czy pełne imię/nazwisko (także dwuczłonowe) pasuje do maski. */
export function matchesMask(mask: string | null | undefined, full: string | null | undefined): boolean {
  if (!mask || !full) return !mask && !full;
  const mp = parts(mask), fp = parts(full);
  return mp.length === fp.length && mp.every((w, i) => wordMatches(w, fp[i]!));
}

/** Czy PESEL jest zgodny z maską (np. '7**********'). Brak danych = brak sprzeciwu. */
export function peselMatchesMask(mask: string | null | undefined, pesel: string | null | undefined): boolean {
  if (!mask || !pesel) return true;
  return wordMatches(mask, pesel);
}

export interface MaskedPerson { firstName: string; secondNames: string | null; lastName: string; peselMasked?: string | null }
export interface FullPerson {
  firstName: string; secondNames?: string | null; lastName: string; pesel?: string | null;
  /** gdy znamy tylko HMAC PESEL (MSiG), pierwsza cyfra wystarcza do porównania z maską */
  peselFirstDigit?: number | null;
}

/**
 * Zgodność osoby z maską. Drugie imię sprawdzamy tylko, gdy obie strony je mają
 * (podpis kwalifikowany często podaje tylko pierwsze imię).
 */
export function personMatchesMask(m: MaskedPerson, f: FullPerson): boolean {
  if (!matchesMask(m.firstName, f.firstName) || !matchesMask(m.lastName, f.lastName)) return false;
  if (m.secondNames && f.secondNames && !matchesMask(m.secondNames, f.secondNames)) return false;
  if (f.pesel) return peselMatchesMask(m.peselMasked ?? null, f.pesel);
  if (f.peselFirstDigit != null && m.peselMasked && /^\d/.test(m.peselMasked)) return m.peselMasked[0] === String(f.peselFirstDigit);
  return true;
}
