import { describe, expect, it } from 'vitest';
import { crbrRequest, parseCrbr } from '../src/crbr/api.js';

const wrap = (inner: string, status = 'IstniejaInformacje') => `<?xml version="1.0"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body>
<n:PobierzInformacjeOSpolkachIBeneficjentachOdpowiedz xmlns:n="u" xmlns:a="v"><PobierzInformacjeOSpolkachIBeneficjentachOdpowiedzDane>
<a:ListaInformacjiOSpolkachIBeneficjentach>${inner}</a:ListaInformacjiOSpolkachIBeneficjentach><a:Status>${status}</a:Status>
</PobierzInformacjeOSpolkachIBeneficjentachOdpowiedzDane></n:PobierzInformacjeOSpolkachIBeneficjentachOdpowiedz></s:Body></s:Envelope>`;
const pos = (tag: string, kod: string, opis: string) => `<a:${tag}><a:Kod>${kod}</a:Kod><a:Opis>${opis}</a:Opis></a:${tag}>`;
// dane zmyślone; numer w opisie nie ma poprawnej sumy kontrolnej
const spolka = (od: string, nazwisko: string) => `<a:SpolkaIBeneficjenci><a:KRS>0000000001</a:KRS><a:ListaBeneficjentowRzeczywistych>
<a:BeneficjentRzeczywisty><a:PierwszeImie>Test</a:PierwszeImie><a:KolejneImiona>Jan, Adam</a:KolejneImiona><a:Nazwisko>${nazwisko}&#322;&#xF3;w</a:Nazwisko>
<a:Obywatelstwo><a:Kod>PL</a:Kod><a:Nazwa>POLSKA</a:Nazwa></a:Obywatelstwo><a:KrajZamieszkania><a:Kod>PL</a:Kod></a:KrajZamieszkania>
<a:ListaInformacjiOUdzialach><a:InformacjaOUdzialach><a:UprawnieniaWlascicielskieBezposrednie>${pos('UprawnieniaWlascicielskie', '01', 'Udziały')}${pos('JednostkaMiary', '02', '%')}<a:Ilosc>62.5</a:Ilosc></a:UprawnieniaWlascicielskieBezposrednie></a:InformacjaOUdzialach>
<a:InformacjaOUdzialach><a:UprawnieniaWlascicielskiePosrednie>przez X sp. z o.o., nr 11111111111</a:UprawnieniaWlascicielskiePosrednie></a:InformacjaOUdzialach>
<a:InformacjaOUdzialach><a:InneUprawnienia>${pos('RodzajInnychUprawnien', '006', 'Wyższe stanowisko kierownicze')}</a:InneUprawnienia></a:InformacjaOUdzialach></a:ListaInformacjiOUdzialach></a:BeneficjentRzeczywisty>
</a:ListaBeneficjentowRzeczywistych><a:DataPoczatkuPrezentacjiZgloszenia>${od}</a:DataPoczatkuPrezentacjiZgloszenia></a:SpolkaIBeneficjenci>`;

describe('CRBR', () => {
  it('czyta najnowsze zgłoszenie, uprawnienia i słowniki, a z opisu usuwa numery', () => {
    const a = parseCrbr(wrap(spolka('2020-01-01', 'Dawny') + spolka('2025-03-04', 'Nowy')));
    expect(a).toMatchObject({ found: true, reportedOn: '2025-03-04', corrected: false, disputed: false });
    expect(a.beneficiaries).toHaveLength(1);
    expect(a.beneficiaries[0]).toMatchObject({ firstName: 'Test', secondNames: 'Jan Adam', lastName: 'Nowyłów', isGroup: false, pesel: null, citizenship: ['PL'], residence: 'PL' });
    expect(a.beneficiaries[0]!.rights).toEqual([
      { t: 'direct', c: '01', u: '02', n: 62.5 }, { t: 'indirect', o: 'przez X sp. z o.o., nr [numer]' }, { t: 'other', c: '006' }]);
    expect(a.dict).toContainEqual(['direct', '01', 'Udziały']);
  });
  it('odróżnia brak zgłoszenia od błędu', () => {
    expect(parseCrbr(wrap('', 'BrakInformacji')).found).toBe(false);
    expect(() => parseCrbr(wrap('', 'BladFormalny'))).toThrow(/CRBR/);
    expect(() => parseCrbr('<html/>')).toThrow(/CRBR/);
  });
  it('przyjmuje tylko numer KRS', () => {
    expect(crbrRequest('0000028860')).toContain('<ns1:KRS>0000028860</ns1:KRS>');
    expect(() => crbrRequest('1</ns1:KRS>')).toThrow();
  });
});
