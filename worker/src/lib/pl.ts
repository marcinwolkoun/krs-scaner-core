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

/** Kwota z wolnego tekstu wpisu. Trzy cyfry po ostatnim znaku to tysiące („4,000 ZŁ”, „12 200.000”), jedna lub dwie to grosze („5,000.00”),
 * a co najmniej cztery ciągiem to długie rozwinięcie dziesiętne („135.613,353584447”). */
function amountInText(t: string): number {
  const long = /^(.*)[.,](\d{4,})$/.exec(t);
  if (long) return Math.round(Number(`${long[1]!.replace(/[^\d]/g, '')}.${long[2]}`) * 100) / 100;
  const m = /^(.*?)(?:[.,](\d{1,2}))?$/.exec(t.replace(/\s/g, ''))!;
  return Number(m[1]!.replace(/[.,]/g, '') + (m[2] ? `.${m[2]}` : ''));
}

/** Najniższa wartość nominalna udziału dozwolona przez prawo (art. 154 § 2 k.s.h.). */
const MIN_NOMINAL = 50;

/**
 * Udziały wspólnika z opisu w KRS: '100 UDZIAŁÓW O ŁĄCZNEJ WARTOŚCI 5.000,00 ZŁ' -> { count: 100, value: 5000 }.
 * Sądy wpisują to dowolnie: ZŁ, ZŁOTYCH, PLN albo bez waluty, WARTOŚĆ albo WYSOKOŚĆ, liczby słownie w nawiasach,
 * czasem wartość jednego udziału zamiast łącznej. `capital` (kapitał spółki) pozwala rozpoznać ten ostatni przypadek.
 */
export function parseSharesText(s: string | null | undefined, capital?: number | null): { count: number | null; value: number | null } {
  if (!s) return { count: null, value: null };
  const t = s.toUpperCase().replace(/\((?![^)]*KAŻD)[^)\d]*\)|\/[^/\d]*\//g, ' ').replace(/\s+/g, ' ');
  const nums = [...t.matchAll(/\d+(?:[ .,]\d+)*/g)].map((m) => {
    const before = t.slice(0, m.index), after = t.slice(m.index + m[0].length);
    return {
      n: amountInText(m[0]),
      shares: /^\s*(?:SZTUK\w*\s+)?(?:UDZIA|AKCJ)/.test(after),
      unit: /^[\s.,;-]*(?:ZŁ\w*|PLN)?[^\d,;]{0,40}KAŻD/.test(after) || /(?:^| )PO $/.test(before),
      money: /^[\s.,;-]*(?:ZŁ|ZL|PLN)/.test(after),
      total: /(?:[ŁL][ĄA]CZN|OGÓLN)[^\d]*$/.test(before),
      worth: /(?:WARTO|WYSOKO)[^\d]*$/.test(before),
    };
  });
  const count = (nums.find((x) => x.shares) ?? (nums[0] && !nums[0].money && !nums[0].total && !nums[0].worth ? nums[0] : undefined))?.n ?? null;
  const cand = nums.filter((x) => !x.shares && !x.unit);
  let value = (cand.find((x) => x.total) ?? cand.find((x) => x.worth) ?? cand.find((x) => x.money))?.n ?? null;
  const unit = nums.find((x) => x.unit && !x.shares)?.n ?? null;
  if (value === null && unit !== null && count) value = unit * count;
  // „ŁĄCZNA” wartość poniżej 50 zł na udział, a pomnożona przez liczbę udziałów mieści się w kapitale: to wartość jednego udziału
  if (value !== null && count && capital && value >= MIN_NOMINAL && value / count < MIN_NOMINAL && value * count <= capital) value *= count;
  return { count, value };
}

export function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, a: string, b: string) => a + b.toUpperCase());
}
