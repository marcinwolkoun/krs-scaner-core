import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { matchesMask, peselMatchesMask, personMatchesMask } from '../src/persons/mask.js';
import { extractSigners } from '../src/persons/signers.js';

describe('maski API KRS', () => {
  it('dopasowuje pierwszą literę i długość', () => {
    expect(matchesMask('K*******', 'Kowalski')).toBe(true);
    expect(matchesMask('K*******', 'Kowalska')).toBe(true);
    expect(matchesMask('K*******', 'Kowal')).toBe(false);
    expect(matchesMask('N*******', 'Kowalski')).toBe(false);
    expect(matchesMask('Ś******-N****', 'Świątek-Nowak')).toBe(true);
    expect(matchesMask('Ś******', 'Świątek-Nowak')).toBe(false);
  });
  it('sprawdza pierwszą cyfrę PESEL, gdy jest', () => {
    expect(peselMatchesMask('8**********', '85020312345')).toBe(true);
    expect(peselMatchesMask('7**********', '85020312345')).toBe(false);
    expect(peselMatchesMask(null, '85020312345')).toBe(true);
  });
  it('drugie imię sprawdza tylko, gdy obie strony je mają', () => {
    const m = { firstName: 'Ł*****', secondNames: 'P****', lastName: 'Ś******-N****', peselMasked: '8**********' };
    expect(personMatchesMask(m, { firstName: 'Łukasz', lastName: 'Świątek-Nowak' })).toBe(true);
    expect(personMatchesMask(m, { firstName: 'Łukasz', secondNames: 'Jan', lastName: 'Świątek-Nowak' })).toBe(false);
  });
});

describe('podpisy e-sprawozdania', () => {
  const xml = readFileSync(new URL('./fixtures/signatures/podpisy-syntetyczne.xml', import.meta.url), 'utf8');
  it('czyta podpis kwalifikowany (GN/SN/PNOPL) i pomija certyfikat CA', () => {
    const s = extractSigners(xml);
    expect(s).toHaveLength(2);
    expect(s[0]).toMatchObject({ firstName: 'Łukasz', secondNames: 'Piotr', lastName: 'Świątek-Nowak', pesel: '85020312345', method: 'certificate', signedAt: '2025-06-20T10:15:00Z' });
  });
  it('czyta profil zaufany zakodowany base64', () => {
    expect(extractSigners(xml)[1]).toMatchObject({ firstName: 'Anna', lastName: 'Kowalczyk', pesel: '90070712345', method: 'trusted_profile' });
  });
  it('plik bez podpisów daje pustą listę', () => {
    expect(extractSigners('<a><b>1</b></a>')).toEqual([]);
  });
});
