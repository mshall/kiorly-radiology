import { randomUUID } from "node:crypto";
import { reconcile } from "@kiorly/engines";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Tx } from "./db.ts";
import type { Deps } from "./deps.ts";

/**
 * E32 reconciliation and settlement on the shared @kiorly/engines `reconcile`:
 *  - finance imports Kiorly Pay payout lines or bank statement lines (signed amounts in minor units, reference, value date); a line is recorded once per
 *    source and external id, so a re-import changes nothing;
 *  - a run matches the period's unmatched ledger postings of online payments (captures through Kiorly Pay = +, refunds = -; reference = the intent or
 *    refund id) with the unmatched lines (engines: exact, reference, amount and date within a tolerance); every posting and every line is matched at most
 *    once (unique keys plus one run at a time per centre), so re-runs and parallel runs never double-count;
 *  - a period settlement is prepared, approved by a second person (engines approve: maker-checker) and released only with no open exceptions (engines
 *    release). Kiorly never holds or moves funds here; it records what the statements say.
 */
const SOURCES = ["KIORLY_PAY_PAYOUT", "BANK"]; const DAY = /^\d{4}-\d{2}-\d{2}$/;
const bad = (m: string) => new DomainError("INVALID_INPUT", m);
const conv = (e: unknown): never => { const m = (e as Error).message ?? "refused"; throw new DomainError(/maker|checker|approv/i.test(m) ? "SECOND_APPROVER_REQUIRED" : /exception/i.test(m) ? "OPEN_EXCEPTIONS" : "INVALID_TRANSITION", m.slice(0, 200)); };

export function reconciliationApi(d: Deps) {
  const { db } = d;
  const period = (q: { from?: unknown; to?: unknown }) => { if (typeof q.from !== "string" || typeof q.to !== "string" || !DAY.test(q.from) || !DAY.test(q.to) || q.from > q.to) throw bad("from and to are YYYY-MM-DD, from not after to"); return { from: q.from, to: q.to }; };
  /** The period's online-payment postings toward the payment provider: captures (+) and refunds (-), with their reference (intent or refund id). */
  async function ledgerSide(c: Tx, orgId: string, from: string, to: string, onlyUnmatched: boolean) {
    const rows = (await c.query(`select l.posting_key, l.amount_minor, l.currency, l.created_at, l.kind, l.debit_account, l.credit_account from ledger_entries l
      where l.org_id=$1 and (l.debit_account like 'PSP:%' or l.credit_account like 'PSP:%') and l.created_at::date between $2 and $3
      ${onlyUnmatched ? "and not exists (select 1 from recon_matches m where m.org_id=l.org_id and m.posting_key=l.posting_key)" : ""} order by l.id`, [orgId, from, to])).rows;
    return rows.map((r) => {
      const sign = String(r.debit_account).startsWith("PSP:") ? 1 : -1;
      const key = String(r.posting_key); const ref = key.startsWith("online-refund:") ? key.slice("online-refund:".length) : key.split(":")[1] ?? key;
      return { id: key, amountMinor: sign * Number(r.amount_minor), reference: ref, date: new Date(r.created_at).toISOString().slice(0, 10), currency: String(r.currency) };
    });
  }
  async function lineSide(c: Tx, orgId: string, from: string, to: string, onlyUnmatched: boolean) {
    return (await c.query(`select s.* from statement_lines s where s.org_id=$1 and s.value_date between $2 and $3
      ${onlyUnmatched ? "and not exists (select 1 from recon_matches m where m.org_id=s.org_id and m.line_id=s.id)" : ""} order by s.value_date, s.id`, [orgId, from, to])).rows
      .map((r) => ({ id: String(r.id), amountMinor: Number(r.amount_minor), reference: String(r.reference), date: new Date(r.value_date).toLocaleDateString("en-CA"), currency: String(r.currency) }));
  }

  async function importStatementLines(p: Principal, i: { source?: unknown; lines?: unknown }) {
    requirePermission(p, "radiology.finance.view");
    if (!SOURCES.includes(i.source as string)) throw bad(`source is ${SOURCES.join(" or ")}`);
    const lines = i.lines as { externalId?: unknown; amountMinor?: unknown; currency?: unknown; reference?: unknown; valueDate?: unknown }[];
    if (!Array.isArray(lines) || !lines.length || lines.length > 5000) throw bad("1 to 5000 lines");
    for (const l of lines) if (typeof l.externalId !== "string" || !l.externalId.trim() || l.externalId.length > 120 || !Number.isSafeInteger(l.amountMinor) || l.amountMinor === 0 || typeof l.currency !== "string" || !/^[A-Z]{3}$/.test(l.currency) || typeof l.reference !== "string" || l.reference.length > 200 || typeof l.valueDate !== "string" || !DAY.test(l.valueDate))
      throw bad("each line has externalId, a non-zero whole amountMinor, currency (ISO), reference and valueDate (YYYY-MM-DD)");
    return db.tenant(p.orgId, async (c) => {
      let inserted = 0;
      for (const l of lines) inserted += (await c.query("insert into statement_lines(org_id,id,source,external_id,amount_minor,currency,reference,value_date,imported_by,imported_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict (org_id,source,external_id) do nothing",
        [p.orgId, randomUUID(), i.source, (l.externalId as string).trim(), l.amountMinor, l.currency, (l.reference as string).trim(), l.valueDate, p.userId, d.now()])).rowCount ?? 0;
      await audit(c, p.orgId, p.userId, "STATEMENT_LINES_IMPORTED", "statement", String(i.source), { received: lines.length, inserted });
      return { received: lines.length, inserted, duplicates: lines.length - inserted };
    });
  }
  /** One run for the period: engines reconcile over the unmatched postings and lines; matches recorded once (one run at a time per centre). */
  async function reconcileRun(p: Principal, q: { from?: unknown; to?: unknown; toleranceDays?: unknown }) {
    requirePermission(p, "radiology.finance.view"); const { from, to } = period(q);
    const tol = q.toleranceDays === undefined ? 3 : Number(q.toleranceDays); if (!Number.isInteger(tol) || tol < 0 || tol > 14) throw bad("toleranceDays is 0 to 14");
    return db.tenant(p.orgId, async (c) => {
      await c.query("select pg_advisory_xact_lock(hashtext($1))", [`recon:${p.orgId}`]);
      const ledger = await ledgerSide(c, p.orgId, from, to, true), lines = await lineSide(c, p.orgId, from, to, true);
      await d.reconBarrier?.(); // tests only: hold every parallel run here so they would all read the same unmatched set (the lock above makes them take turns)
      const r = reconcile.reconcile(ledger, lines, tol); const runId = randomUUID(); let recorded = 0;
      for (const m of r.matches) {
        const a = ledger.find((x) => x.id === m.ledgerId)!, b = lines.find((x) => x.id === m.lineId)!;
        if (a.amountMinor !== b.amountMinor || a.currency !== b.currency) continue; // balanced only: an equal amount in the same currency, whatever the match kind
        recorded += (await c.query("insert into recon_matches(org_id,posting_key,line_id,kind,run_id,matched_at) values($1,$2,$3,$4,$5,$6) on conflict do nothing", [p.orgId, m.ledgerId, m.lineId, m.kind, runId, d.now()])).rowCount ?? 0;
      }
      await audit(c, p.orgId, p.userId, "RECONCILIATION_RUN", "period", `${from}..${to}`, { matched: recorded, toleranceDays: tol });
      return { runId, matched: recorded, unmatchedLedger: ledger.length - recorded, unmatchedLines: lines.length - recorded };
    });
  }
  async function reconciliationStatus(p: Principal, q: { from?: unknown; to?: unknown }) {
    requirePermission(p, "radiology.finance.view"); const { from, to } = period(q);
    return db.tenant(p.orgId, async (c) => {
      const ledger = await ledgerSide(c, p.orgId, from, to, true), lines = await lineSide(c, p.orgId, from, to, true);
      const matched = Number((await c.query("select count(*)::int n from recon_matches m join statement_lines s on s.org_id=m.org_id and s.id=m.line_id where m.org_id=$1 and s.value_date between $2 and $3", [p.orgId, from, to])).rows[0].n);
      return { from, to, matched, exceptions: { ledger: ledger.map(({ id, amountMinor, reference, date }) => ({ postingKey: id, amountMinor, reference, date })), lines: lines.map(({ id, amountMinor, reference, date }) => ({ lineId: id, amountMinor, reference, date })) } };
    });
  }
  async function prepareSettlement(p: Principal, q: { from?: unknown; to?: unknown }) {
    requirePermission(p, "radiology.finance.view"); const { from, to } = period(q);
    return db.tenant(p.orgId, async (c) => {
      const s = (await c.query("select coalesce(sum(s.amount_minor),0)::bigint a, max(s.currency) cur from recon_matches m join statement_lines s on s.org_id=m.org_id and s.id=m.line_id where m.org_id=$1 and s.value_date between $2 and $3", [p.orgId, from, to])).rows[0];
      const id = randomUUID();
      try { await c.query("insert into recon_settlements(org_id,id,period_from,period_to,amount_minor,currency,state,prepared_by,created_at) values($1,$2,$3,$4,$5,$6,'PREPARED',$7,$8)", [p.orgId, id, from, to, Number(s.a), s.cur ?? "EGP", p.userId, d.now()]); }
      catch (e) { if ((e as { code?: string }).code === "23505") throw new DomainError("DUPLICATE", "this period already has an open settlement"); throw e; }
      await audit(c, p.orgId, p.userId, "SETTLEMENT_PREPARED", "settlement", id, { from, to, amountMinor: Number(s.a) });
      return { settlementId: id, amountMinor: Number(s.a), state: "PREPARED" };
    });
  }
  async function loadSettlement(c: Tx, orgId: string, id: string) {
    const r = (await c.query("select * from recon_settlements where org_id=$1 and id=$2 for update", [orgId, id])).rows[0]; if (!r) throw new DomainError("NOT_FOUND", "settlement");
    return { r, s: { id: String(r.id), amountMinor: Number(r.amount_minor), preparedBy: String(r.prepared_by), ...(r.approved_by ? { approvedBy: String(r.approved_by) } : {}), state: r.state as "PREPARED" | "APPROVED" | "RELEASED" } };
  }
  /** A second person approves (engines approve: the preparer cannot). */
  async function approveSettlement(p: Principal, id: string) {
    requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => {
      const { s } = await loadSettlement(c, p.orgId, id);
      const a = (() => { try { return reconcile.approve(s, p.userId); } catch (e) { return conv(e); } })();
      await c.query("update recon_settlements set state=$3, approved_by=$4 where org_id=$1 and id=$2", [p.orgId, id, a.state, a.approvedBy]);
      await audit(c, p.orgId, p.userId, "SETTLEMENT_APPROVED", "settlement", id); return { settlementId: id, state: a.state };
    });
  }
  /** Released only when the period has no open exceptions (engines release). */
  async function releaseSettlement(p: Principal, id: string) {
    requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => {
      const { r, s } = await loadSettlement(c, p.orgId, id);
      const from = new Date(r.period_from).toLocaleDateString("en-CA"), to = new Date(r.period_to).toLocaleDateString("en-CA");
      const open = (await ledgerSide(c, p.orgId, from, to, true)).length + (await lineSide(c, p.orgId, from, to, true)).length;
      const x = (() => { try { return reconcile.release(s, open); } catch (e) { return conv(e); } })();
      await c.query("update recon_settlements set state=$3, released_by=$4, released_at=$5 where org_id=$1 and id=$2", [p.orgId, id, x.state, p.userId, d.now()]);
      await audit(c, p.orgId, p.userId, "SETTLEMENT_RELEASED", "settlement", id); return { settlementId: id, state: x.state };
    });
  }
  return { importStatementLines, reconcileRun, reconciliationStatus, prepareSettlement, approveSettlement, releaseSettlement };
}
