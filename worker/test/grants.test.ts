import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { budgetPln, cellDate, parseCalls, voivodeshipOf } from '../src/grants/calls.js';
import { canonName, csvRows, matchProject, NameIndex, projectColumns, voivodeshipsOf } from '../src/grants/projects.js';
import { readXlsx } from '../src/grants/xlsx.js';

/** Najprostszy plik XLSX (zip z deflate) z arkuszami podanymi jako tablice wierszy; teksty jako sharedStrings. */
function xlsx(sheets: Record<string, (string | number)[][]>): Buffer {
  const strings: string[] = [];
  const si = (s: string) => { let i = strings.indexOf(s); if (i < 0) { i = strings.length; strings.push(s); } return i; };
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const col = (i: number) => String.fromCharCode(65 + i);
  const files: [string, string][] = [];
  const names = Object.keys(sheets);
  names.forEach((name, k) => {
    const rows = sheets[name]!.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => typeof v === 'number'
      ? `<c r="${col(j)}${i + 1}"><v>${v}</v></c>` : `<c r="${col(j)}${i + 1}" t="s"><v>${si(v)}</v></c>`).join('')}</row>`).join('');
    files.push([`xl/worksheets/sheet${k + 1}.xml`, `<worksheet><sheetData>${rows}</sheetData></worksheet>`]);
  });
  files.push(['xl/workbook.xml', `<workbook xmlns:r="r"><sheets>${names.map((n, k) => `<sheet name="${esc(n)}" sheetId="${k + 1}" r:id="rId${k + 1}"/>`).join('')}</sheets></workbook>`]);
  files.push(['xl/_rels/workbook.xml.rels', `<Relationships>${names.map((_, k) => `<Relationship Id="rId${k + 1}" Target="worksheets/sheet${k + 1}.xml"/>`).join('')}</Relationships>`]);
  files.push(['xl/sharedStrings.xml', `<sst>${strings.map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`).join('')}</sst>`]);
  const local: Buffer[] = [], central: Buffer[] = [];
  let off = 0;
  for (const [name, body] of files) {
    const data = deflateRawSync(Buffer.from(body)), n = Buffer.from(name);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(data.length, 18); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(data.length, 20); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    local.push(lh, n, data); central.push(ch, n); off += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...local, cd, end]);
}

const NAT_HEAD = ['Nr działania/\npoddziałania', 'Nazwa działania/poddziałania', 'Program', 'Tryb naboru', 'Data rozpoczęcia konkursu (nabór wniosków)', 'Data zakończenia konkursu', 'Obszar wsparcia', 'Instytucja Organizująca Konkurs', 'Budżet konkursu\n (mln zł)', 'Link do naboru', 'Grupa docelowa'];
const REG_HEAD = ['Lp.', 'Nr działania/poddziałania', 'Nazwa działania/poddziałania', 'Data rozpoczęcia naboru (rrrr-mm-dd)', 'Data zakończenia naboru (rrrr-mm-dd)', 'Czy nabór jest nowy? (wybierz TAK/ NIE)', 'Instytucja organizująca nabór (pełna nazwa)', 'Budżet naboru (w milionach złotych, dwa miejsca po przecinku)', 'Link do naboru (jeśli nie ogłoszony, to planowana data ogłoszenia)', 'Czy nabór jest dla przedsiębiorców? (wybierz TAK/ NIE)', 'Uwagi'];

describe('nabory MFiPR', () => {
  it('czyta XLSX i rozpoznaje kolumny programów krajowych, scalając duplikaty z arkusza NOWE', () => {
    const smart = ['1.1', 'Ścieżka SMART (nabór dla konsorcjów)', 'FENG', 'konkurencyjny', 46358, 46416, 'Projekty B+R', 'Narodowe Centrum Badań i Rozwoju', 350, 'https://www.funduszeunijne.gov.pl/nabory/sciezka-smart/', 'Konsorcja przedsiębiorstw'];
    const buf = xlsx({
      Aktualne_konkurencyjne: [NAT_HEAD, smart, ['2.18', 'Rozwój oferty OI dla firm', 'FENG', 'konkuencyjny', 46371, 46434, 'Ośrodki innowacji', 'PARP', 25, 'Link do naboru zostanie opublikowany 3.12 na stronie: https://www.funduszeunijne.gov.pl/strony/skorzystaj/nabory/', 'OI']],
      NOWE_konkurencyjne: [NAT_HEAD, smart],
      Niekonkurenc_nowe: [NAT_HEAD.slice(0, 10), ['2.4.', 'Współpraca międzysektorowa', 'FERC', 'niekonkurencyjny', 'grudzień\n\ntermin niepotwierdzony', 'grudzień', 'Open source w JST', 'CPPC', 12, 'link do naboru będzie dostępny w dniu publikacji naboru']],
    });
    const calls = parseCalls(readXlsx(buf), 'national', 'krajowe.xlsx');
    expect(calls).toHaveLength(3);
    expect(calls[0]).toMatchObject({ scope: 'national', program: 'Fundusze Europejskie dla Nowoczesnej Gospodarki', actionNo: '1.1', startsOn: '2026-12-02', endsOn: '2027-01-29', budgetPln: 350_000_000, mode: 'konkurencyjny', isNew: true, target: 'Konsorcja przedsiębiorstw' });
    expect(calls[1]).toMatchObject({ url: 'https://www.funduszeunijne.gov.pl/strony/skorzystaj/nabory/', isNew: false });
    expect(calls[2]).toMatchObject({ startsOn: null, endsOn: null, dateNote: 'grudzień termin niepotwierdzony – grudzień', url: null, mode: 'niekonkurencyjny', isNew: true });
  });

  it('dzieli nabory regionalne na województwa i pomija sumy oraz arkusze pomocnicze', () => {
    const buf = xlsx({
      'Wielkopolskie': [REG_HEAD, [1, '03.02', 'Rozwój zrównoważonej mobilności miejskiej', 46363, 46444, 'TAK', 'Zarząd Województwa Wielkopolskiego', 6124430.07, 46363, 'NIE', '']],
      'Opolskie': [REG_HEAD, [1, 'FEOP.02.05', 'Odpady i GOZ', '2026-11-25', '2026-12-16', 'NIE', 'IZ FEO', 15, 'https://funduszeue.opolskie.pl/nabory/25', 'TAK', 'Subregiony'], ['', '', '', '', '', '', 'SUMA', 15, '', '', '']],
      'Warmia i Mazury': [REG_HEAD, [2, 'FEWM.18.03', 'Gotowość cywilna mieszkańców', 46346, 46398, 'NIE', 'UMWW-M', 19, 'https://funduszeeuropejskie.warmia.mazury.pl/nabory/367', 'NIE', '']],
      Arkusz1: [['Fundusze Europejskie dla Dolnego Śląska 2021-2027']],
    });
    const calls = parseCalls(readXlsx(buf), 'regional', 'regionalne.xlsx');
    expect(calls.map((c) => c.voivodeship)).toEqual(['wielkopolskie', 'opolskie', 'warmińsko-mazurskie']);
    expect(calls[0]).toMatchObject({ program: 'Fundusze Europejskie dla Wielkopolski', budgetPln: 6124430, url: null, urlNote: 'planowane ogłoszenie 2026-12-07', isNew: true, forBusiness: false });
    expect(calls[1]).toMatchObject({ startsOn: '2026-11-25', endsOn: '2026-12-16', budgetPln: 15_000_000, forBusiness: true, notes: 'Subregiony' });
  });

  it('rozpoznaje województwa po nazwach arkuszy bez mylenia podobnych', () => {
    expect(['Kujawsko-Pomorskie', 'Pomorskie', 'Zachodniopomorskie', 'Małopolskie', 'Wielkopolskie', 'Opolskie', 'Dolnośląskie', 'Śląskie', 'Arkusz1'].map(voivodeshipOf))
      .toEqual(['kujawsko-pomorskie', 'pomorskie', 'zachodniopomorskie', 'małopolskie', 'wielkopolskie', 'opolskie', 'dolnośląskie', 'śląskie', null]);
  });

  it('zamienia daty i budżety', () => {
    expect(cellDate('46310')).toBe('2026-10-15');
    expect(cellDate('5.1.2027')).toBe('2027-01-05');
    expect(cellDate('do ustalenia')).toBeNull();
    expect(budgetPln('40.799999999999997')).toBe(40_800_000);
    expect(budgetPln('28971428.57')).toBe(28_971_429);
    expect(budgetPln('0')).toBeNull();
  });
});

describe('dotacje przyznane', () => {
  it('sprowadza nazwy beneficjentów i spółek do jednej postaci', () => {
    expect(canonName('KODWERK Sp. z o.o.')).toBe('kodwerk spolka z ograniczona odpowiedzialnoscia');
    expect(canonName('KODWERK SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ')).toBe('kodwerk spolka z ograniczona odpowiedzialnoscia');
    expect(canonName('Łódzka Fabryka S.A.')).toBe('lodzka fabryka spolka akcyjna');
    expect(canonName('"ALFA-BUD" Sp.k.')).toBe('alfa bud spolka komandytowa');
    expect(canonName('BETA P.S.A.')).toBe('beta prosta spolka akcyjna');
  });

  it('nie przypisuje dotacji, gdy nazwa pasuje do kilku spółek', () => {
    const ix = new NameIndex();
    ix.add('KODWERK SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ', 'a');
    ix.add('DUBEL SPÓŁKA AKCYJNA', 'b');
    ix.add('Dubel S.A.', 'c');
    expect(ix.get('Kodwerk sp. z o.o.')).toBe('a');
    expect(ix.get('DUBEL S.A.')).toBeNull();
    expect(ix.get('Jan Kowalski')).toBeNull();
  });

  it('czyta CSV z polami w cudzysłowie i dopasowuje projekty', async () => {
    const csv = [
      'Lista projektów … stan na 1 listopada 2026;;;',
      'Nazwa projektu/ Project name;Opis projektu/ Project summary;Numer umowy/decyzji/ Contract number;Nazwa beneficjenta/ Beneficiary name;Fundusz/ Fund;Program/ Programme;Priorytet/ Priority;Działanie/ Measure;Wartość projektu (w zł)/ Total project value (PLN);Poziom unijnego dofinansowania w procentach (w %)/ Union co-financing rate (%);Dofinansowanie z UE (w zł)/ EU co-financing (PLN);Miejsce realizacji projektu/ Project location ;Data rozpoczęcia projektu/ Project start date;Data zakończenia projektu/ Project end date',
      'Robot B+R;"Opis z ""cudzysłowem""\ni nową linią; średnik";FENG.01.01-IP.02-0001/24;Kodwerk Sp. z o.o.;EFRR;Fundusze Europejskie dla Nowoczesnej Gospodarki;1;1.1;1 000 000,00;80,00;800 000,00;WOJ.: LUBELSKIE, POW.: Lublin, GM.: Lublin | WOJ.: MAZOWIECKIE, POW.: Warszawa;2024-01-01;2026-12-31',
      'Sklep;Opis;FEMA.01.01-0002/24;Jan Kowalski Usługi;EFRR;FEM;1;1.1;10 000,00;50,00;5 000,00;WOJ.: MAZOWIECKIE;2024-01-01;2025-01-01',
    ].join('\r\n');
    async function* chunks() { for (let i = 0; i < csv.length; i += 7) yield csv.slice(i, i + 7); }
    const rows: string[][] = [];
    for await (const r of csvRows(chunks())) rows.push(r);
    expect(rows).toHaveLength(4);
    expect(rows[2]![1]).toBe('Opis z "cudzysłowem"\ni nową linią; średnik');
    const cols = projectColumns(rows[1]!)!;
    const ix = new NameIndex();
    ix.add('KODWERK SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ', 'id-1');
    expect(matchProject(rows[2]!, cols, ix, '2021-2027')).toMatchObject({
      contractNo: 'FENG.01.01-IP.02-0001/24', entityId: 'id-1', title: 'Robot B+R', totalValue: 1_000_000, euAmount: 800_000, euRate: 80,
      voivodeships: ['lubelskie', 'mazowieckie'], startsOn: '2024-01-01', endsOn: '2026-12-31', measure: '1.1',
    });
    expect(matchProject(rows[3]!, cols, ix, '2021-2027')).toBeNull();
    expect(voivodeshipsOf('Cały kraj')).toEqual(['cały kraj']);
  });
});
