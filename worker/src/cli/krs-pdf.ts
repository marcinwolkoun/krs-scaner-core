/**
 * Osoby z ręcznie pobranego odpisu KRS (PDF z wyszukiwarki KRS).
 *   npm run persons:krs-pdf -- Odpis_Aktualny_KRS_0000012345.pdf [--load]
 * Bez --load wypisuje osoby (bez PESEL). Z --load: zapisuje PDF w etl.raw_document
 * (contains_pii), dopasowuje osoby do zanonimizowanych z API KRS tej spółki
 * i zapisuje dowody. Wymaga pdftotext (poppler-utils) i PERSON_ID_PEPPER.
 */
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { parseKrsPdfText, pdfToText } from '../persons/krs-pdf.js';
import { revealPerson } from '../persons/reveal.js';
import { connect } from '../loaders/db.js';

const [file, flag] = process.argv.slice(2);
if (!file) { console.error('Użycie: persons:krs-pdf <odpis.pdf> [--load]'); process.exit(1); }
const x = parseKrsPdfText(await pdfToText(file));
console.log({ krs: x.krs, rodzaj: x.kind, stanNa: x.asOf });
console.table(x.persons.map((p) => ({ rola: p.role, funkcja: p.functionTitle, imie: p.firstName, nazwisko: p.lastName, pesel: p.pesel ? 'jest' : 'brak', aktualna: p.current })));

if (flag === '--load') {
  if (!x.krs) throw new Error('Nie znaleziono numeru KRS w odpisie');
  const sql = connect();
  const [e] = await sql<{ id: string }[]>`select id from public.entity where krs = ${x.krs}`;
  if (!e) throw new Error(`Brak podmiotu ${x.krs} w bazie – najpierw krs:fetch --load`);
  const bytes = await readFile(file);
  const sha = createHash('sha256').update(bytes).digest();
  // sam PDF zostaje poza bazą (zawiera PESEL); zapisujemy tylko odcisk i metadane
  const [doc] = await sql<{ id: string }[]>`
    insert into etl.raw_document (source, external_id, kind, content_sha256, content_type, size_bytes, payload, contains_pii)
    values ('manual', ${x.krs}, ${'krs_odpis_pdf_' + x.kind}, ${sha}, 'application/pdf', ${bytes.length},
            ${sql.json({ asOf: x.asOf, persons: x.persons.length })}, true)
    on conflict (source, kind, external_id, content_sha256) do update set fetched_at = now()
    returning id`;
  for (const p of x.persons.filter((q) => q.current)) {
    const r = await revealPerson(sql, e.id, p, {
      kind: 'krs_odpis_pdf', source: 'manual', rawDocumentId: doc!.id, observedOn: x.asOf,
      detail: { role: p.role, functionTitle: p.functionTitle },
    });
    console.log(`${p.firstName} ${p.lastName} (${p.role}): ${r.action}`);
  }
  await sql.end();
}
