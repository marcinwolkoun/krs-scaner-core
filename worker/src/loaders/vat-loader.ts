import type { VatStatusExtract } from '../connectors/core/canonical.js';
import type { Sql } from './db.js';

/** Zapis sprawdzenia VAT, rachunków i flagi ryzyka dla podmiotu spoza rejestru VAT. */
export async function loadVatStatus(sql: Sql, entityId: string, v: VatStatusExtract): Promise<void> {
  await sql.begin(async (tx) => {
    const t = tx as unknown as Sql;
    // Bez zmiany statusu odświeżamy ostatni wpis zamiast dopisywać nowy (baza na planie Free rośnie wolniej).
    const same = await t`
      update public.vat_check set checked_at = now(), as_of_date = ${v.asOfDate}, mf_request_id = ${v.mfRequestId}
      where id = (select id from public.vat_check where entity_id = ${entityId} order by checked_at desc limit 1)
        and status = ${v.status} and registration_date is not distinct from ${v.registrationDate}
        and removal_date is not distinct from ${v.removalDate} and restoration_date is not distinct from ${v.restorationDate}
      returning id`;
    if (same.length === 0) await t`
      insert into public.vat_check (entity_id, as_of_date, status, registration_date, removal_date, removal_basis, restoration_date, mf_request_id)
      values (${entityId}, ${v.asOfDate}, ${v.status}, ${v.registrationDate}, ${v.removalDate}, ${v.removalBasis}, ${v.restorationDate}, ${v.mfRequestId})`;
    for (const iban of v.accounts) {
      await t`
        insert into public.bank_account (entity_id, iban, is_virtual, first_seen, last_seen)
        values (${entityId}, ${'PL' + iban.replace(/^PL/, '')}, false, ${v.asOfDate}, ${v.asOfDate})
        on conflict (entity_id, iban) do update set last_seen = greatest(bank_account.last_seen, excluded.last_seen)`;
    }
    // Brak na białej liście = średnie, nie wysokie: ok. 1/3 aktywnych spółek nie jest czynnym podatnikiem VAT
    // (holdingi, spółki bez sprzedaży), więc to sygnał do sprawdzenia, a nie dowód ryzyka.
    const flag = v.status === 'not_registered' ? 'vat_not_registered' : v.status === 'exempt' ? 'vat_exempt' : null;
    if (flag) {
      await t`
        insert into public.risk_flag (entity_id, flag, severity, source, details)
        values (${entityId}, ${flag}, ${flag === 'vat_not_registered' ? 'medium' : 'low'}, 'vat_whitelist', ${t.json({ asOf: v.asOfDate, requestId: v.mfRequestId })})
        on conflict (entity_id, flag) where cleared_at is null do nothing`;
    }
    await t`update public.risk_flag set cleared_at = now()
            where entity_id = ${entityId} and cleared_at is null and source = 'vat_whitelist'
              and flag <> all(${flag ? [flag] : []}::public.risk_flag_type[])`;
  });
}
