/**
 * Zapis danych GUS (BIR1.1) do karty spółki: kontakt (www, e-mail), TERYT, PKD z GUS.
 * Dane z KRS mają pierwszeństwo: kontakt uzupełniamy tylko, gdy KRS go nie podał.
 */
import type { Sql } from './db.js';
import type { BirCompany } from '../connectors/regon/bir.js';

export async function loadBirCompany(sql: Sql, entityId: string, c: BirCompany, pkdVersion: '2007' | '2025' = '2007') {
  return sql.begin(async (tx) => {
    await tx`
      update public.entity set
        website    = coalesce(website, ${c.website}),
        email      = coalesce(email, ${c.email}),
        teryt_voiv = coalesce(teryt_voiv, ${c.address.teryt?.slice(0, 2) ?? null}),
        nip        = coalesce(nip, ${c.nip}),
        regon      = coalesce(regon, ${c.regon || null}),
        last_synced_at = now()
      where id = ${entityId}`;
    if (!c.pkd.length) return { pkd: 0 };
    const codes = await tx<{ id: number; code: string }[]>`
      select id, code from public.pkd_code where version::text = ${pkdVersion} and code in ${tx(c.pkd.map((p) => p.code))}`;
    const byCode = new Map(codes.map((r) => [r.code, r.id]));
    await tx`update public.entity_pkd set valid_to = current_date where entity_id = ${entityId} and source = 'regon' and valid_to is null`;
    let n = 0;
    for (const p of c.pkd) {
      const id = byCode.get(p.code);
      if (!id) continue;
      await tx`
        insert into public.entity_pkd (entity_id, pkd_id, is_primary, source, valid_from)
        values (${entityId}, ${id}, ${p.primary}, 'regon', current_date)
        on conflict (entity_id, pkd_id, source) do update set is_primary = excluded.is_primary, valid_to = null`;
      n++;
    }
    // PKD przeważające z GUS, gdy KRS go nie podał
    const primary = c.pkd.find((p) => p.primary);
    const pid = primary ? byCode.get(primary.code) : undefined;
    if (pid) await tx`update public.entity set primary_pkd_id = coalesce(primary_pkd_id, ${pid}) where id = ${entityId}`;
    return { pkd: n };
  });
}
