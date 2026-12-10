import type { VatStatusExtract } from '../connectors/core/canonical.js';
import type { Sql } from './db.js';

/** Zapis sprawdzenia VAT, rachunków i flagi ryzyka dla podmiotu spoza rejestru VAT. */
export async function loadVatStatus(sql: Sql, entityId: string, v: VatStatusExtract): Promise<void> {
  await sql.begin(async (tx) => {
    const t = tx as unknown as Sql;
    await t`
      insert into public.vat_check (entity_id, as_of_date, status, registration_date, removal_date, removal_basis, restoration_date, mf_request_id)
      values (${entityId}, ${v.asOfDate}, ${v.status}, ${v.registrationDate}, ${v.removalDate}, ${v.removalBasis}, ${v.restorationDate}, ${v.mfRequestId})`;
    for (const iban of v.accounts) {
      await t`
        insert into public.bank_account (entity_id, iban, is_virtual, first_seen, last_seen)
        values (${entityId}, ${'PL' + iban.replace(/^PL/, '')}, false, ${v.asOfDate}, ${v.asOfDate})
        on conflict (entity_id, iban) do update set last_seen = greatest(bank_account.last_seen, excluded.last_seen)`;
    }
    const flag = v.status === 'not_registered' ? 'vat_not_registered' : v.status === 'exempt' ? 'vat_exempt' : null;
    if (flag) {
      await t`
        insert into public.risk_flag (entity_id, flag, severity, source, details)
        values (${entityId}, ${flag}, ${flag === 'vat_not_registered' ? 'high' : 'low'}, 'vat_whitelist', ${t.json({ asOf: v.asOfDate, requestId: v.mfRequestId })})
        on conflict (entity_id, flag) where cleared_at is null do nothing`;
    }
    await t`update public.risk_flag set cleared_at = now()
            where entity_id = ${entityId} and cleared_at is null and source = 'vat_whitelist'
              and flag <> all(${flag ? [flag] : []}::public.risk_flag_type[])`;
  });
}
