/** Pomocnicze funkcje dla danych z polskich rejestrów. */

export const VOIVODESHIP_TERYT: Record<string, string> = {
  'dolnośląskie': '02', 'kujawsko-pomorskie': '04', 'lubelskie': '06', 'lubuskie': '08',
  'łódzkie': '10', 'małopolskie': '12', 'mazowieckie': '14', 'opolskie': '16',
  'podkarpackie': '18', 'podlaskie': '20', 'pomorskie': '22', 'śląskie': '24',
  'świętokrzyskie': '26', 'warmińsko-mazurskie': '28', 'wielkopolskie': '30', 'zachodniopomorskie': '32',
};

export function terytOfVoivodeship(name: string | null | undefined): string | null {
  if (!name) return null;
  return VOIVODESHIP_TERYT[name.trim().toLowerCase()] ?? null;
}

/** '05.03.2001' lub '2001-03-05' -> '2001-03-05' */
export function toIsoDate(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = s.trim();
  let m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(t);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** '5.000,00' / '5 000,00' / '5000.00' -> 5000 */
export function parsePlAmount(s: string | number | null | undefined): number | null {
  if (s === null || s === undefined) return null;
  if (typeof s === 'number') return s;
  let t = s.replace(/[^\d,.-]/g, '').replace(/[.,]$/, '');
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  // '40.000.000' albo '800.000' – kropki jako separator tysięcy
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  const n = Number(t);
  return t !== '' && Number.isFinite(n) ? n : null;
}

/** '100 UDZIAŁÓW O ŁĄCZNEJ WARTOŚCI 5.000,00 ZŁ' -> { count: 100, value: 5000 } */
export function parseSharesText(s: string | null | undefined): { count: number | null; value: number | null } {
  if (!s) return { count: null, value: null };
  const count = /^\s*([\d\s.]+)\s+(UDZIA|AKCJ)/i.exec(s);
  const value = /WARTO[ŚS]CI\s+([\d\s.,]+)\s*Z[ŁL]/i.exec(s);
  return {
    count: count?.[1] ? Number(count[1].replace(/[\s.]/g, '')) : null,
    value: value?.[1] ? parsePlAmount(value[1]) : null,
  };
}

export function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase());
}
