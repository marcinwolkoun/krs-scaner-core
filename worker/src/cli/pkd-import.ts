/**
 * Wgrywa pełny słownik PKD 2007 (nazwy urzędowe grup, klas, działów, sekcji) i naprawia
 * spółki, którym wcześniej błędnie przypisano kody PKD 2025 jako PKD 2007.
 *
 *   npm run pkd:import            # słownik + naprawa + odświeżenie pkd_closure
 *   npm run pkd:import -- --dry   # tylko raport, bez zmian
 */
import { connect } from '../loaders/db.js';
import { PKD2007, PKD2025_SUBCLASSES, ensurePkd, importPkd2007 } from '../loaders/pkd-dictionary.js';

const dry = process.argv.includes('--dry');
const sql = connect();
const subclasses = PKD2007.filter((e) => e.level === 'subclass').map((e) => e.code);

const bad = await sql<{ entity_id: string; pkd_id: number; code: string; name: string; is_primary: boolean; source: string; valid_from: string | null; valid_to: string | null }[]>`
  with wrong as (
    select distinct ep.entity_id from public.entity_pkd ep
    join public.pkd_code pc on pc.id = ep.pkd_id and pc.version = '2007' and pc.level = 'subclass'
    where pc.code <> all(${subclasses}::text[])
      -- tylko kody istniejące w PKD 2025; stare kody PKD 2004 (np. 51.70.A) zostają przy 2007
      and pc.code = any(${PKD2025_SUBCLASSES.map((e) => e.code)}::text[]))
  select ep.entity_id, ep.pkd_id, pc.code, pc.name, ep.is_primary, ep.source::text, ep.valid_from::text, ep.valid_to::text
  from public.entity_pkd ep join wrong w using (entity_id)
  join public.pkd_code pc on pc.id = ep.pkd_id and pc.version = '2007'`;
const entities = new Set(bad.map((b) => b.entity_id));
console.log(`Spółki z kodami PKD 2025 zapisanymi jako PKD 2007: ${entities.size} (${bad.length} przypisań)`);
if (dry) { await sql.end(); process.exit(0); }

const dict = await importPkd2007(sql);
console.log(`Słownik PKD 2007: dodano ${dict.inserted}, zastąpiono nazw zastępczych ${dict.renamed}`);

await sql.begin(async (tx) => {
  for (const b of bad) {
    const id2025 = await ensurePkd(tx as unknown as typeof sql, '2025', b.code, b.name);
    if (!id2025) continue;
    await tx`delete from public.entity_pkd where entity_id = ${b.entity_id} and pkd_id = ${b.pkd_id} and source = ${b.source}::data_source`;
    await tx`
      insert into public.entity_pkd (entity_id, pkd_id, is_primary, source, valid_from, valid_to)
      values (${b.entity_id}, ${id2025}, ${b.is_primary}, ${b.source}::data_source, ${b.valid_from}, ${b.valid_to})
      on conflict (entity_id, pkd_id, source) do nothing`;
    await tx`update public.entity set primary_pkd_id = ${id2025} where id = ${b.entity_id} and primary_pkd_id = ${b.pkd_id}`;
  }
  // Kody "PKD 2007" spoza słownika, już nieużywane: usuwamy od liści w górę.
  const codes = PKD2007.map((e) => e.code);
  for (const level of ['subclass', 'class', 'group', 'division', 'section']) {
    const r = await tx`
      delete from public.pkd_code pc where pc.version = '2007' and pc.level = ${level}::pkd_level
        and pc.code <> all(${codes}::text[])
        and not exists (select 1 from public.entity_pkd ep where ep.pkd_id = pc.id)
        and not exists (select 1 from public.entity e where e.primary_pkd_id = pc.id)
        and not exists (select 1 from public.pkd_code ch where ch.parent_id = pc.id)
        and not exists (select 1 from public.pkd_aggregate a where a.pkd_id = pc.id)
        and not exists (select 1 from public.sector_multiple s where s.pkd_id = pc.id)`;
    if (r.count) console.log(`Usunięto błędnych kodów 2007 (${level}): ${r.count}`);
  }
});
await sql`select public.refresh_pkd_closure()`;
const [s] = await sql`select count(*) filter (where version = '2007') as v2007, count(*) filter (where version = '2025') as v2025,
  count(*) filter (where name ~ '^(Sekcja|Dział|Grupa|Klasa|Podklasa) ') as placeholders from public.pkd_code`;
console.log('pkd_code:', s);
await sql.end();
