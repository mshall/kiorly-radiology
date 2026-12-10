// ADR-113 for radiology: the accrual journal derived from the append-only ledger, charges, claims and report releases, and the second person on refunds.
import { checkCutover } from "./fi-settings.ts";
import { randomUUID } from "node:crypto";
import { DomainError } from "@kiorly/radiology-domain";
import { localDate } from "@kiorly/vertical-framework";
import type { Principal } from "./auth.ts";
import type { Tx } from "./db.ts";
import type { Deps } from "./deps.ts";
import { requirePermission } from "./auth.ts";
import { audit } from "./db.ts";
import { buildJournal, type Billed } from "./posting.ts";

export async function accountingCutover(c: Tx, orgId: string): Promise<string | null> {
  return (await c.query("select to_char(starts_on, 'YYYY-MM-DD') as starts_on from accounting_cutover where org_id=$1", [orgId])).rows[0]?.starts_on ?? null;
}

/**
 * From the cut-over, every refund needs an approved request from a different person, whatever the amount. Marks the request as used by `key`;
 * a retry with the same key finds it again. Does nothing while no cut-over applies.
 */
export async function useRefundApproval(c: Tx, orgId: string, bookingId: string, amountMinor: number, key: string, now: string): Promise<void> {
  const from = await accountingCutover(c, orgId);
  if (!from || now.slice(0, 10) < from) return;
  const row = (await c.query("select id from refund_request where org_id=$1 and booking_id=$2 and amount_minor=$3 and approved_by is not null and (used_key is null or used_key=$4) order by created_at limit 1 for update", [orgId, bookingId, amountMinor, key])).rows[0];
  if (!row) throw new DomainError("REFUND_NEEDS_APPROVAL", "ask for the refund and have a different person approve it");
  await c.query("update refund_request set used_key=$3 where org_id=$1 and id=$2", [orgId, row.id, key]);
}

export function accountingApi(d: Deps) {
  const { db } = d;

  async function requestRefund(p: Principal, bookingId: string, i: { amountMinor?: unknown; reason?: unknown } | undefined) {
    requirePermission(p, "radiology.finance.view");
    const amount = Number(i?.amountMinor), reason = typeof i?.reason === "string" ? i.reason.trim() : "";
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new DomainError("INVALID_INPUT", "amountMinor must be a positive whole number of minor units");
    if (reason.length < 3) throw new DomainError("REASON_REQUIRED", "a refund needs a reason");
    return db.tenant(p.orgId, async (c) => {
      const pay = (await c.query("select paid_minor - refunded_minor as left from payments where booking_id=$1", [bookingId])).rows[0];
      if (!pay) throw new DomainError("NOT_FOUND", "payment");
      if (amount > Number(pay.left)) throw new DomainError("REFUND_EXCEEDS_PAID", "refund exceeds the amount paid");
      const id = randomUUID();
      await c.query("insert into refund_request(org_id,id,booking_id,amount_minor,reason,requested_by) values($1,$2,$3,$4,$5,$6)", [p.orgId, id, bookingId, amount, reason, p.userId]);
      await audit(c, p.orgId, p.userId, "REFUND_REQUESTED", "booking", bookingId, { requestId: id, amountMinor: amount });
      return { id, bookingId, amountMinor: amount, status: "PENDING" as const };
    });
  }

  async function approveRefund(p: Principal, id: string) {
    requirePermission(p, "radiology.finance.view");
    return db.tenant(p.orgId, async (c) => {
      const r = (await c.query("select * from refund_request where org_id=$1 and id=$2 for update", [p.orgId, id])).rows[0];
      if (!r) throw new DomainError("NOT_FOUND", "refund request");
      if (r.requested_by === p.userId) throw new DomainError("SECOND_PERSON_REQUIRED", "the person who asked cannot approve");
      if (!r.approved_by) {
        await c.query("update refund_request set approved_by=$3, approved_at=now() where org_id=$1 and id=$2", [p.orgId, id, p.userId]);
        await audit(c, p.orgId, p.userId, "REFUND_APPROVED", "booking", r.booking_id, { requestId: id });
      }
      return { id, bookingId: r.booking_id as string, amountMinor: Number(r.amount_minor), status: "APPROVED" as const };
    });
  }

  /** Requests not yet used by a refund. */
  async function openRefundRequests(p: Principal) {
    requirePermission(p, "radiology.finance.view");
    return db.tenant(p.orgId, async (c) => (await c.query("select id, booking_id, amount_minor, reason, requested_by, approved_by from refund_request where org_id=$1 and used_key is null order by created_at limit 200", [p.orgId])).rows
      .map((r) => ({ id: r.id as string, bookingId: r.booking_id as string, amountMinor: Number(r.amount_minor), reason: r.reason as string, mine: r.requested_by === p.userId, approved: !!r.approved_by })));
  }

  /** A booking is delivered when its first report is released. Off until a cut-over date exists. */
  async function journal(p: Principal, q: { month?: string }) {
    requirePermission(p, "radiology.finance.view");
    const month = q.month ?? "";
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new DomainError("DATE_INVALID", "month is YYYY-MM");
    if (p.departmentIds !== "*") throw new DomainError("FORBIDDEN", "the journal covers the whole organisation");
    return db.tenant(p.orgId, async (c) => {
      const cutover = await accountingCutover(c, p.orgId);
      if (!cutover) return { status: "NOT_ENABLED" as const, month };
      const tz = (await c.query("select timezone from organizations where id=$1", [p.orgId])).rows[0].timezone as string;
      const day = (at: Date | string) => localDate(new Date(at).toISOString(), tz);
      // ponytail: reads the organisation's whole billing history; page by period when volumes make that slow
      const rows = async (sql: string) => (await c.query(sql, [p.orgId])).rows as Array<Record<string, any>>;
      const delivered = await rows(`select e.booking_id, min(a.at) as at from audit_log a join reports r on r.id=a.entity_id join exams e on e.id=r.exam_id where a.org_id=$1 and a.action='REPORT_RELEASED' group by 1`);
      const charges = await rows(`select booking_id, payer, amount_minor, currency from charge_items x left join lateral (select currency from ledger_entries l where l.org_id=x.org_id and l.posting_key='charge:'||x.id) l on true where x.org_id=$1 and x.status<>'VOIDED'`);
      const money = await rows(`select id, kind, debit_account, credit_account, amount_minor, currency, source_id, posting_key, created_at from ledger_entries where org_id=$1 and source_type='booking' and kind in ('PAYMENT','REFUND') order by id`);
      const approvals = await rows(`select booking_id, amount_minor, requested_by, approved_by, used_key from refund_request where org_id=$1 and used_key is not null`);
      const refundedBy = await rows(`select entity_id, actor, at from audit_log where org_id=$1 and action in ('REFUND','ONLINE_REFUND_REQUESTED')`);
      const claims = await rows(`select c.id, c.data, i.booking_id from insurance_claims c left join invoices i on i.org_id=c.org_id and i.id=c.data->>'invoiceRef' where c.org_id=$1`);

      const account = (a: string) => (a === "CASH:CASH" ? ("CASH" as const) : ("BANK" as const));
      const bookings = new Set([...charges.map((x) => x.booking_id), ...money.map((x) => x.source_id)]);
      const notPosted: Array<{ ref: string; reason: "CLAIM_NOT_LINKED" }> = [];
      const remitted = claims.flatMap((cl) => {
        const paidAt = (cl.data.history as Array<{ status: string; at: string }>).filter((h) => h.status === "PART_PAID" || h.status === "PAID").map((h) => h.at);
        const list = (cl.data.remittances ?? []) as Array<{ ref: string; paidMinor: number }>;
        if (list.length && !cl.booking_id) { notPosted.push({ ref: cl.id, reason: "CLAIM_NOT_LINKED" }); return []; }
        return list.map((r, i) => ({ bookingId: cl.booking_id as string, ref: `${cl.id}:${r.ref}`, on: day(paidAt[i] ?? paidAt.at(-1)!), debtor: "PAYER" as const, account: "BANK" as const, amountMinor: r.paidMinor }));
      });
      const docs: Billed[] = [...bookings].map((id) => {
        const mine = charges.filter((x) => x.booking_id === id), moves = money.filter((x) => x.source_id === id);
        const of = (payer: string) => mine.filter((x) => x.payer === payer).reduce((a, x) => a + Number(x.amount_minor), 0);
        const at = delivered.find((x) => x.booking_id === id)?.at;
        return {
          ref: id, currency: (mine.find((x) => x.currency)?.currency ?? moves[0]?.currency ?? "EGP") as string,
          deliveredOn: at && mine.length ? day(at) : null, patientMinor: of("SELF"), payerMinor: of("INSURANCE"), taxMinor: 0,
          collections: [
            ...moves.filter((x) => x.kind === "PAYMENT").map((x) => ({ ref: x.posting_key as string, on: day(x.created_at), debtor: "PATIENT" as const, account: account(x.debit_account), amountMinor: Number(x.amount_minor) })),
            ...remitted.filter((r) => r.bookingId === id),
          ],
          refunds: moves.filter((x) => x.kind === "REFUND").map((x) => {
            // a cash refund's ledger key carries the approval's key; an online refund is matched by booking and amount
            const online = String(x.posting_key).startsWith("online-refund:");
            const two = approvals.find((a) => a.booking_id === id && (online ? String(a.used_key).startsWith("online-refund:") && Number(a.amount_minor) === Number(x.amount_minor) : String(x.posting_key).includes(String(a.used_key))));
            return { ref: x.posting_key as string, on: day(x.created_at), account: account(x.credit_account), amountMinor: Number(x.amount_minor), requestedBy: two?.requested_by ?? refundedBy.find((a) => a.entity_id === id)?.actor ?? null, approvedBy: two?.approved_by ?? null };
          }),
        };
      });
      const [y, m] = month.split("-").map(Number) as [number, number];
      const first = `${month}-01`, last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      return { status: "ENABLED" as const, month, basis: "ACCRUAL (management accounting, ADR-113)", ...buildJournal(docs, { cutover, from: first, to: last }), notPosted };
    });
  }

  /** The first day of a month that has not started; null removes it while it has not started. Reversible until then. */
  async function setCutover(p: Principal, body: { startsOn?: unknown } | undefined) {
    requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => {
      const tz = (await c.query("select timezone from organizations where id=$1", [p.orgId])).rows[0].timezone as string;
      let next: string | null;
      try { next = checkCutover(await accountingCutover(c, p.orgId), body?.startsOn ?? null, localDate(d.now(), tz)); } catch (e) { throw new DomainError("INVALID_INPUT", (e as Error).message); }
      if (next) await c.query("insert into accounting_cutover(org_id, starts_on, set_by) values($1,$2,$3) on conflict (org_id) do update set starts_on=excluded.starts_on, set_by=excluded.set_by, set_at=now()", [p.orgId, next, p.userId]);
      else await c.query("delete from accounting_cutover where org_id=$1", [p.orgId]);
      await audit(c, p.orgId, p.userId, "ACCOUNTING_CUTOVER_SET", "organization", p.orgId, { startsOn: next });
      return { cutover: next };
    });
  }

  return { setCutover, requestRefund, approveRefund, openRefundRequests, accountingJournal: journal };
}
