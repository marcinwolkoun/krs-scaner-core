import { describe, expect, it } from 'vitest';
import { countPesel, isPesel, maskIds } from '../src/lib/sensitive.js';

/** Numer testowy składany w locie, żeby w publicznym repozytorium nie było żadnego ciągu wyglądającego jak PESEL. */
const make = (ten: string) => { for (let c = 0; c < 10; c++) if (isPesel(ten + c)) return ten + c; throw new Error(ten); };
const p = make('4405140135');

describe('wrażliwe dane', () => {
  it('rozpoznaje PESEL po sumie kontrolnej i dacie', () => {
    expect(isPesel(p)).toBe(true);
    expect(isPesel(p.slice(0, 10) + ((Number(p[10]) + 1) % 10))).toBe(false);
    expect(countPesel(`A ${p}, B (${p}) 1${p} a${p} ${p}-1`)).toBe(2);
  });
  it('czyści logi, a zostawia KRS, NIP, daty i dłuższe numery', () => {
    expect(maskIds(`osoba ${p} i ${p.slice(0, 6)} ${p.slice(6)}`)).toBe('osoba [numer] i [numer]');
    const ok = 'KRS 0000186884, NIP 5250001009, 2026-12-28T07:12:30.542197Z, 52244860343678, wpis 12 z 2026-12-28';
    expect(maskIds(ok)).toBe(ok);
  });
});
