/** Walidacja i normalizacja polskich identyfikatorów (NIP, REGON, KRS). */

const digits = (s: string) => s.replace(/[^0-9]/g, '');

export function normalizeNip(input: string): string | null {
  const d = digits(input.replace(/^PL/i, ''));
  return d.length === 10 && isValidNip(d) ? d : null;
}

export function isValidNip(nip: string): boolean {
  if (!/^\d{10}$/.test(nip)) return false;
  const w = [6, 5, 7, 2, 3, 4, 5, 6, 7];
  const sum = w.reduce((acc, wi, i) => acc + wi * Number(nip[i]), 0);
  const check = sum % 11;
  return check !== 10 && check === Number(nip[9]);
}

export function isValidRegon(regon: string): boolean {
  if (/^\d{9}$/.test(regon)) {
    const w = [8, 9, 2, 3, 4, 5, 6, 7];
    const sum = w.reduce((acc, wi, i) => acc + wi * Number(regon[i]), 0);
    return (sum % 11) % 10 === Number(regon[8]);
  }
  if (/^\d{14}$/.test(regon)) {
    const w = [2, 4, 8, 5, 0, 9, 7, 3, 6, 1, 2, 4, 8];
    const sum = w.reduce((acc, wi, i) => acc + wi * Number(regon[i]), 0);
    return (sum % 11) % 10 === Number(regon[13]) && isValidRegon(regon.slice(0, 9));
  }
  return false;
}

/** REGON 14-cyfrowy zakończony '00000' to REGON jednostki macierzystej (9 cyfr). */
export function normalizeRegon(input: string | null | undefined): string | null {
  if (!input) return null;
  const d = input.replace(/[^0-9]/g, '');
  const r = d.length === 14 && d.endsWith('00000') ? d.slice(0, 9) : d;
  return isValidRegon(r) ? r : null;
}

/** KRS nie ma sumy kontrolnej: 10 cyfr z zerami wiodącymi. */
export function normalizeKrs(input: string | number): string | null {
  const d = digits(String(input));
  if (d.length === 0 || d.length > 10) return null;
  return d.padStart(10, '0');
}

/** Dopisuje cyfrę kontrolną do 9 cyfr NIP (używane przez generator danych mock). */
export function withNipChecksum(nine: string): string | null {
  const w = [6, 5, 7, 2, 3, 4, 5, 6, 7];
  const check = w.reduce((acc, wi, i) => acc + wi * Number(nine[i]), 0) % 11;
  return check === 10 ? null : nine + String(check);
}

export function withRegonChecksum(eight: string): string {
  const w = [8, 9, 2, 3, 4, 5, 6, 7];
  const check = (w.reduce((acc, wi, i) => acc + wi * Number(eight[i]), 0) % 11) % 10;
  return eight + String(check);
}
