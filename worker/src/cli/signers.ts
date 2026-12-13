/**
 * Osoby z podpisów pod e-sprawozdaniem (XML lub osobny plik .xades).
 *   npm run persons:signers -- plik.xml [plik2.xades ...] [--load <KRS>]
 * Bez --load wypisuje podpisujących (bez PESEL). Z --load dopasowuje ich do osób
 * zanonimizowanych w API KRS dla tej spółki i zapisuje dowód w person_evidence.
 * Wymaga PERSON_ID_PEPPER, gdy podpis zawiera PESEL.
 */
import { readFile } from 'node:fs/promises';
import { extractSigners, type Signer } from '../persons/signers.js';
import { revealPerson } from '../persons/reveal.js';
import { connect } from '../loaders/db.js';
import { normalizeKrs } from '../lib/identifiers.js';

const args = process.argv.slice(2);
const li = args.indexOf('--load');
const krs = li >= 0 ? normalizeKrs(args[li + 1] ?? '') : null;
const files = args.filter((_, i) => li < 0 || (i !== li && i !== li + 1));
if (!files.length) { console.error('Użycie: persons:signers <plik...> [--load <KRS>]'); process.exit(1); }

const signers: Signer[] = [];
for (const f of files) signers.push(...extractSigners(await readFile(f, 'utf8')));
console.log(signers.map((s) => ({ imie: s.firstName, drugieImiona: s.secondNames, nazwisko: s.lastName, pesel: s.pesel ? 'jest' : 'brak', metoda: s.method, podpisano: s.signedAt })));

if (krs) {
  const sql = connect();
  const [e] = await sql<{ id: string }[]>`select id from public.entity where krs = ${krs}`;
  if (!e) throw new Error(`Brak podmiotu ${krs} w bazie – najpierw krs:fetch --load`);
  for (const s of signers) {
    const r = await revealPerson(sql, e.id, s, {
      kind: 'fs_signature', source: 'rdf', observedOn: s.signedAt?.slice(0, 10) ?? null, detail: { method: s.method },
    });
    console.log(`${s.firstName} ${s.lastName}: ${r.action}`);
  }
  await sql.end();
}
