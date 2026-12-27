import { describe, expect, it } from 'vitest';
import { contractValue, isCompanyName, nationalIds, plainText, toAward } from '../src/bzp/notices.js';

const body = (v: string[], together = 'Nie') => `<h2>SEKCJA VII</h2><p>7.1.) Czy zamówienie zostało udzielone wykonawcom wsp&oacute;lnie ubiegającym się o udzielenie zamówienia: <span>${together}</span></p>${v.map((x) => `<h3>8.2.) Wartość umowy/umowy ramowej: <span>${x}</span></h3><h3>8.3.) Okres: 12 miesięcy</h3>`).join('')}`;
const notice = (contractors: [string | null, string | null][], html: string) => ({
  objectId: '08df5a54-ba51-a195-2a2b-3b00011e9e9d', publicationDate: '2026-12-15T02:40:05Z', orderObject: 'Usługi  testowe', cpvCode: '55321000-6 (Usługi),55520000-1 (Inne)',
  organizationName: 'Gmina Test', organizationCity: 'Test', htmlBody: html,
  contractors: contractors.map(([contractorName, contractorNationalId]) => ({ contractorName, contractorNationalId })),
});

describe('BZP', () => {
  it('rozpoznaje NIP i REGON w różnych zapisach', () => {
    expect(nationalIds('NIP: 522-000-37-82').nip).toBe('5220003782');
    expect(nationalIds('PL 522 000 37 82').nip).toBe('5220003782');
    expect(nationalIds('NIP 5220003782, REGON 010334578')).toEqual({ nip: '5220003782', regon: '010334578' });
    expect(nationalIds('5220003783')).toEqual({ nip: null, regon: null });
    expect(nationalIds(null)).toEqual({ nip: null, regon: null });
  });
  it('odróżnia spółki od osób fizycznych', () => {
    for (const n of ['Test sp. z o. o.', 'TEST SP. Z O.O.', 'Test Sp.z o.o. Sp.K.', 'Test Spółka z ograniczoną odpowiedzialnością', 'Test S.A.', 'TEST SA', 'Fundacja Test', 'Test sp. j.', 'Test Spółka Akcyjna', 'A. TESTOWY SP. JAWNA', 'Test Spółką z ograniczoną odpowiedzialnością Spółką komandytową']) expect(isCompanyName(n), n).toBe(true);
    for (const n of ['Usługi Jan Testowy', 'Jan Testowy, Anna Testowa s.c.', 'PHU TEST Jan Testowy', 'Test Spółka cywilna', 'Salon Testowy', '']) expect(isCompanyName(n), n).toBe(false);
  });
  it('sumuje części, gdy wygrał jeden wykonawca', () => {
    const a = toAward(notice([['Test sp. z o.o.', '5220003782'], [null, null], ['Test Sp. z o.o.', 'NIP 5220003782']], body(['1000,50 PLN', '2 000 PLN'])))!;
    expect(a).toMatchObject({ title: 'Usługi testowe', cpv: '55321000', consortium: false, value: 3000.5, published: '2026-12-15' });
    expect(a.winners).toHaveLength(1);
  });
  it('nie podaje kwoty przy konsorcjum, kilku wykonawcach i obcej walucie', () => {
    expect(toAward(notice([['Test S.A.', '5220003782']], body(['10,00 PLN'], 'Tak')))).toMatchObject({ consortium: true, value: null });
    expect(toAward(notice([['Test S.A.', '5220003782'], ['Jan Testowy', null]], body(['10,00 PLN', '5,00 PLN'])))!).toMatchObject({ value: null });
    expect(contractValue(plainText(body(['10,00 EUR'])))).toBeNull();
  });
  it('pomija postępowania unieważnione', () => expect(toAward(notice([[null, null]], ''))).toBeNull());
});
