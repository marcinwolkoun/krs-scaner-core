/** Data wykreślenia podmiotu z KRS według odpisu pełnego; null, gdy odpis nie mówi o wykreśleniu. */
import { toIsoDate } from '../../lib/pl.js';

export function struckOffDate(raw: unknown): string | null {
  const odpis = (raw as { odpis?: Record<string, { wpis?: unknown }> } | null)?.odpis;
  const entries = (odpis?.naglowekP ?? odpis?.naglowekS)?.wpis;
  if (!Array.isArray(entries) || !entries.length) return null;
  // liczy się ostatni wpis: po uchyleniu wykreślenia pojawiają się kolejne
  const last = [...(entries as { numerWpisu?: unknown; opis?: unknown; dataWpisu?: unknown }[])].sort((a, b) => Number(a.numerWpisu) - Number(b.numerWpisu)).at(-1)!;
  return /WYKREŚLENIE Z KRAJOWEGO REJESTRU/i.test(String(last.opis ?? '')) ? toIsoDate(String(last.dataWpisu ?? '')) : null;
}
