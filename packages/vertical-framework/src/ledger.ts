/**
 * E31 Financial Ledger (Gate D): one balanced posting per money movement, written in the same transaction as the business change. A posting has one debit and
 * one credit account and a positive whole amount in minor units, so every entry balances by construction and every organisation nets to zero. Postings are
 * idempotent on (organisation, posting key): a replay or a racing duplicate posts nothing. The table is append-only (database triggers refuse UPDATE, DELETE and
 * TRUNCATE): a correction is a mirror posting (accounts swapped, same amount, `mirrorsKey` = the original), never an edit.
 * Table (each product's migration): ledger_entries(id, org_id, posting_key, kind, debit_account, credit_account, amount_minor, currency, source_type, source_id, mirrors_key, created_at).
 */
import type { SqlClient } from "./inbox-store.ts";
import { PeriodPostingRefusedError, type PeriodGuardPort } from "./period-guard.ts";

export interface LedgerPosting { postingKey: string; kind: string; debit: string; credit: string; amountMinor: number; currency: string; sourceType: string; sourceId: string; mirrorsKey?: string }

export async function postLedger(c: SqlClient, orgId: string, e: LedgerPosting, guard?: PeriodGuardPort): Promise<boolean> {
  if (!Number.isSafeInteger(e.amountMinor) || e.amountMinor <= 0) throw new Error(`ledger amount must be a positive whole number of minor units: ${e.amountMinor}`);
  if (e.debit === e.credit) throw new Error("ledger debit and credit accounts must differ");
  if (guard) {
    const d = await guard.assertPostingAllowed({ orgId, postingKey: e.postingKey, kind: e.kind, sourceType: e.sourceType, sourceId: e.sourceId, amountMinor: e.amountMinor, currency: e.currency });
    if (!d.allowed) throw new PeriodPostingRefusedError(d.code ?? "POSTING_PERIOD_BLOCKED");
  }
  const r = await c.query(`insert into ledger_entries(org_id,posting_key,kind,debit_account,credit_account,amount_minor,currency,source_type,source_id,mirrors_key)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict (org_id, posting_key) do nothing`,
    [orgId, e.postingKey.slice(0, 200), e.kind, e.debit, e.credit, e.amountMinor, e.currency, e.sourceType, e.sourceId, e.mirrorsKey ?? null]);
  return (r.rowCount ?? 0) > 0;
}

/** Posts the mirror of an existing posting (accounts swapped, same amount). Nothing to mirror = nothing posted. */
export async function postMirror(c: SqlClient, orgId: string, originalKey: string, mirror: { postingKey: string; kind: string }, guard?: PeriodGuardPort): Promise<boolean> {
  const o = (await c.query("select * from ledger_entries where org_id=$1 and posting_key=$2", [orgId, originalKey])).rows[0];
  if (!o) return false;
  return postLedger(c, orgId, { postingKey: mirror.postingKey, kind: mirror.kind, debit: o.credit_account, credit: o.debit_account, amountMinor: Number(o.amount_minor), currency: o.currency, sourceType: o.source_type, sourceId: o.source_id, mirrorsKey: originalKey }, guard);
}
