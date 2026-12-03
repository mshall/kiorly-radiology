import { DomainError } from "@kiorly/vertical-framework";
import { PAYMENT_METHODS, PROCEDURES, balance, claimEvent, draftClaim, draftInvoice, invoiceState, invoiceTotal, issueInvoice, itemInsuranceEvent, itemPaymentEvent, lineLabel, linesFromPlan, paidNet, patientPlanView, procedure, recordReceipt, validateFeeSchedule, voidInvoice,
  workOrderOverview, planStatus } from "@kiorly/dental-domain";
import type { Claim, ClaimEvent, FeeSchedule, Invoice, InvoiceLine, PaymentEvent, TreatmentPlan } from "@kiorly/dental-domain";
import { emit } from "./outbox.ts";
import { arr, bad, checkRev, ident, nextCounter, notFound, num, obj, oneOf, row, str } from "./core.ts";
import type { Ctx, Op, Rec } from "./core.ts";
import { postLedger, postMirror } from "@kiorly/vertical-framework";

const BILL = ["dental.billing.manage"];
const ok = (x: Ctx, suffix = "") => ({ key: `${x.key}${suffix}`, actor: x.p.userId, at: x.now });
const invView = (r: Rec) => { const i = r.invoice as Invoice; return { id: r.id, rev: r.rv, invoice: i, totalMinor: invoiceTotal(i), paidMinor: paidNet(i), balanceMinor: balance(i), state: invoiceState(i) }; };
const clView = (r: Rec) => ({ id: r.id, rev: r.rv, claim: r.claim as Claim });
const csvCell = (v: unknown) => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

async function syncItems(x: Ctx, inv: Invoice, ev: PaymentEvent, suffix: string) {
  if (!inv.planId) return;
  const pr = (await x.c.query("select * from plans where org_id=$1 and id=$2 for update", [x.orgId, inv.planId])).rows[0] as Rec | undefined; if (!pr) return;
  let plan = pr.plan as TreatmentPlan;
  for (const l of inv.lines) if (l.itemId) { const it = plan.items.find((n) => n.id === l.itemId); if (!it) continue; try { plan = itemPaymentEvent(plan, it.id, ev, { key: `${inv.id}:${l.itemId}:${suffix}`, actor: x.p.userId, at: x.now }); } catch { /* an item already in a later payment state keeps it */ } }
  await x.c.query("update plans set plan=$3, rv=rv+1 where org_id=$1 and id=$2", [x.orgId, inv.planId, JSON.stringify(plan)]);
}

/** A receipt (payment or refund) on an issued invoice: the invoice, the plan items it bills, the ledger and the event, in the caller's transaction.
 *  Shared by the billing desk (cash, card, transfer) and the Kiorly Pay callback (WS5, ledger account PSP:<model>). Idempotent per x.key. */
export async function applyReceipt(x: Ctx, id: string, r: { kind: "PAYMENT" | "REFUND"; amountMinor: number; method: (typeof PAYMENT_METHODS)[number]; reference?: string; ledgerAccount: string; mirrorsKey?: string; expectedRev?: unknown }) {
  const row0 = await row(x.c, "invoices", x.orgId, id, true); if (r.expectedRev !== undefined) checkRev(row0, r.expectedRev);
  const rid = `rc-${x.key}`.slice(0, 80);
  const inv = recordReceipt(row0.invoice, { id: rid, kind: r.kind, amountMinor: r.amountMinor, method: r.method, ...(r.reference ? { reference: r.reference } : {}), at: x.now, by: x.p.userId, key: x.key });
  await x.c.query("update invoices set invoice=$3, rv=rv+1 where org_id=$1 and id=$2", [x.orgId, id, JSON.stringify(inv)]);
  const st = invoiceState(inv); await syncItems(x, inv, st === "PAID" ? "pay_full" : r.kind === "REFUND" ? "refund" : "pay_part", `${r.kind}:${x.key}`);
  { // E31 Gate D: a payment moves the receivable into the method's cash (or PSP) account; a refund mirrors it back (accounts swapped) and names the payment it returns
    if (r.kind === "PAYMENT") await postLedger(x.c, x.orgId, { postingKey: `receipt:${id}:${rid}`, kind: "PAYMENT", debit: r.ledgerAccount, credit: "RECEIVABLE", amountMinor: r.amountMinor, currency: inv.currency, sourceType: "invoice", sourceId: id });
    else {
      const last = r.mirrorsKey ?? (await x.c.query("select posting_key from ledger_entries where org_id=$1 and source_type='invoice' and source_id=$2 and kind='PAYMENT' and debit_account=$3 order by id desc limit 1", [x.orgId, id, r.ledgerAccount])).rows[0]?.posting_key as string | undefined;
      await postLedger(x.c, x.orgId, { postingKey: `receipt:${id}:${rid}`, kind: "REFUND", debit: "RECEIVABLE", credit: r.ledgerAccount, amountMinor: r.amountMinor, currency: inv.currency, sourceType: "invoice", sourceId: id, ...(last ? { mirrorsKey: last } : {}) });
    }
  }
  await emit(x.c, x.orgId, "DentalPaymentRecorded", { invoiceId: id, receiptId: rid, kind: r.kind, amountMinor: r.amountMinor, currency: inv.currency, at: x.now }, `DentalPaymentRecorded:${id}:${x.key}`, x.now);
  return invView(await row(x.c, "invoices", x.orgId, id));
}

export function moneyApi(op: Op) {
  // ---------------------------------------------------------------------------- fee schedule and the procedure catalogue
  async function currentFees(x: Ctx): Promise<FeeSchedule & { version: number }> {
    const r = await x.c.query("select value, version from config where org_id=$1 and key='price_list' order by version desc limit 1", [x.orgId]);
    return r.rowCount ? { ...(r.rows[0].value as FeeSchedule), version: r.rows[0].version } : { currency: (await x.cfg()).currency, pricesMinor: {}, version: 0 };
  }
  const feeSet = op({ name: "set-fee-schedule", perm: ["dental.admin"], write: true, admin: true, entity: "fee-schedule" }, async (x, i: Rec) => {
    const f: FeeSchedule = { currency: str(i.currency, "currency", 3), pricesMinor: obj(i.pricesMinor, "pricesMinor") as Record<string, number>, ...(i.externalCodes ? { externalCodes: obj(i.externalCodes, "externalCodes") as Record<string, string> } : {}) };
    const issues = validateFeeSchedule(f, PROCEDURES.map((p) => p.code)); if (issues.length) throw new DomainError("FEE_SCHEDULE_INVALID", issues.join("; "));
    await x.c.query("select pg_advisory_xact_lock(hashtext($1))", [`config:${x.orgId}:price_list:ORGANIZATION`]);
    const v = ((await x.c.query("select coalesce(max(version),0)::int v from config where org_id=$1 and key='price_list'", [x.orgId])).rows[0].v as number) + 1;
    await x.c.query("insert into config(org_id,key,layer,version,value,created_by,reason) values($1,'price_list','ORGANIZATION',$2,$3,$4,$5)", [x.orgId, v, JSON.stringify(f), x.p.userId, str(i.reason ?? "fee schedule update", "reason", 300)]);
    return { id: "fee-schedule", version: v };
  });
  const catalogue = op({ name: "procedure-catalogue", perm: ["dental.view", "dental.admin"] }, async (x) => {
    const f = await currentFees(x);
    return { currency: f.currency, feeVersion: f.version, procedures: PROCEDURES.map((p) => ({ code: p.code, category: p.category, specialty: p.specialty, nameEn: p.nameEn, nameAr: p.nameAr, scope: p.scope, defaultSessions: p.defaultSessions, labWork: !!p.labWork, requiresConsent: !!p.requiresConsent, requiresImaging: p.requiresImaging ?? [], priceMinor: Number.isInteger(f.pricesMinor[p.code]) ? f.pricesMinor[p.code] : null, externalCode: f.externalCodes?.[p.code] ?? null })) };
  });

  // ---------------------------------------------------------------------------- invoices
  /** Applies the invoice's effect on the per-item payment machines (clinical status is never touched). */

  const invDraft = op({ name: "draft-invoice", perm: BILL, write: true, entity: "invoice" }, async (x, i: Rec) => {
    const id = ident(i.invoiceId, "invoiceId"); const patientRef = ident(i.patientRef, "patientRef"); await row(x.c, "patients", x.orgId, patientRef);
    const fees = await currentFees(x); let lines: InvoiceLine[] = []; let planId: string | undefined;
    if (i.planId) {
      planId = ident(i.planId, "planId"); const p = (await row(x.c, "plans", x.orgId, planId)).plan as TreatmentPlan; if (p.patientRef !== patientRef) throw bad("the plan belongs to another patient");
      lines = linesFromPlan(p, arr<string>(i.itemIds, "itemIds").map((n) => ident(n, "itemIds")), fees.pricesMinor);
    }
    for (const [n, l] of arr<Rec>(i.extraLines ?? [], "extraLines").entries()) {
      const code = str(l.code, "code", 30); const price = Number.isInteger(l.unitMinor) ? l.unitMinor : fees.pricesMinor[code];
      if (!procedure(code) && !Number.isInteger(l.unitMinor)) throw bad(`extra line ${code} needs a unit price`);
      if (!Number.isInteger(price)) throw new DomainError("PRICE_MISSING", `no price configured for ${code}`);
      lines.push({ id: `X${n + 1}`, code, qty: Number.isInteger(l.qty) ? l.qty : 1, unitMinor: price, discountMinor: Number.isInteger(l.discountMinor) ? l.discountMinor : 0 });
    }
    const seq = await nextCounter(x.c, x.orgId, "invoice");
    const inv = draftInvoice({ id, number: `INV-${String(seq).padStart(6, "0")}`, patientRef, currency: fees.currency, lines, ...(planId ? { planId } : {}), ...(i.payerId ? { payerId: ident(i.payerId, "payerId") } : {}), at: x.now, by: x.p.userId });
    await x.c.query("insert into invoices(org_id,id,number,patient_ref,plan_id,status,invoice) values($1,$2,$3,$4,$5,$6,$7)", [x.orgId, id, inv.number, patientRef, planId ?? null, inv.status, JSON.stringify(inv)]);
    return invView(await row(x.c, "invoices", x.orgId, id));
  });
  const invIssue = op({ name: "issue-invoice", perm: BILL, write: true, entity: "invoice" }, async (x, i: Rec) => {
    const id = ident(i.invoiceId, "invoiceId"); const r = await row(x.c, "invoices", x.orgId, id, true); checkRev(r, i.expectedRev);
    const inv = issueInvoice(r.invoice, x.now); await x.c.query("update invoices set invoice=$3, status=$4, rv=rv+1 where org_id=$1 and id=$2", [x.orgId, id, JSON.stringify(inv), inv.status]);
    await syncItems(x, inv, "invoice", "issue");
    const total = invoiceTotal(inv); // E31 Gate D: the receivable is recognised once, in the issuing transaction
    if (total > 0) await postLedger(x.c, x.orgId, { postingKey: `invoice:${id}:issued`, kind: "INVOICE", debit: "RECEIVABLE", credit: "REVENUE", amountMinor: total, currency: inv.currency, sourceType: "invoice", sourceId: id });
    await emit(x.c, x.orgId, "DentalInvoiceIssued", { invoiceId: id, patientRef: inv.patientRef, totalMinor: invoiceTotal(inv), currency: inv.currency, at: x.now }, `DentalInvoiceIssued:${id}`, x.now);
    return invView(await row(x.c, "invoices", x.orgId, id));
  });
  const receipt = (name: string, kind: "PAYMENT" | "REFUND") => op({ name, perm: BILL, write: true, entity: "invoice" }, async (x, i: Rec) => {
    const method = oneOf(i.method, "method", PAYMENT_METHODS);
    // WS5: with Kiorly Pay on, online money is recorded only from the gateway's signed callback (never typed in at the desk)
    if (method === "KIORLY_PAY" && x.flags.has("dental.kiorly_pay")) throw new DomainError("USE_KIORLY_PAY", "online payments and their refunds go through Kiorly Pay");
    return applyReceipt(x, ident(i.invoiceId, "invoiceId"), { kind, amountMinor: num(i.amountMinor, "amountMinor"), method, ...(i.reference ? { reference: str(i.reference, "reference", 80) } : {}), ledgerAccount: `CASH:${String(i.method)}`, expectedRev: i.expectedRev });
  });
  const invVoid = op({ name: "void-invoice", perm: BILL, write: true, entity: "invoice" }, async (x, i: Rec) => {
    const id = ident(i.invoiceId, "invoiceId"); const r = await row(x.c, "invoices", x.orgId, id, true); checkRev(r, i.expectedRev);
    const inv = voidInvoice(r.invoice, str(i.reason, "reason", 300)); await x.c.query("update invoices set invoice=$3, status='VOID', rv=rv+1 where org_id=$1 and id=$2", [x.orgId, id, JSON.stringify(inv)]);
    await postMirror(x.c, x.orgId, `invoice:${id}:issued`, { postingKey: `invoice:${id}:void`, kind: "INVOICE_VOID" }); // E31: a void mirrors its invoice (nothing to mirror for a draft)
    return invView(await row(x.c, "invoices", x.orgId, id));
  });
  const invGet = op({ name: "get-invoice", perm: ["dental.billing.view"] }, async (x, i: { invoiceId: string }) => ({ ...invView(await row(x.c, "invoices", x.orgId, i.invoiceId)), labels: { en: Object.fromEntries(PROCEDURES.map((p) => [p.code, lineLabel(p.code, "en")])), ar: Object.fromEntries(PROCEDURES.map((p) => [p.code, lineLabel(p.code, "ar")])) } }));
  const invList = op({ name: "list-invoices", perm: ["dental.billing.view"] }, async (x, i: { patientRef?: string; status?: string }) => ({
    invoices: (await x.c.query("select i.*, p.profile->>'fullName' name from invoices i left join patients p on p.org_id=i.org_id and p.patient_ref=i.patient_ref where i.org_id=$1 and ($2::text is null or i.patient_ref=$2) order by i.created_at desc limit 300", [x.orgId, i.patientRef ?? null])).rows
      .map((r) => ({ ...invView(r as Rec), patientRef: r.patient_ref, patientName: r.name ?? r.patient_ref, number: r.number })).filter((v) => !i.status || v.state === i.status) }));

  // ---------------------------------------------------------------------------- payers, coverage, claims (manual tracking; nothing is sent to a payer)
  const payerSet = op({ name: "set-payer", perm: ["dental.admin", ...BILL], write: true, entity: "payer" }, async (x, i: Rec) => {
    const id = ident(i.payerId, "payerId");
    await x.c.query("insert into payers(org_id,id,name,active,notes) values($1,$2,$3,$4,$5) on conflict (org_id,id) do update set name=$3, active=$4, notes=$5", [x.orgId, id, str(i.name, "name", 120), i.active !== false, i.notes ? str(i.notes, "notes", 300) : null]);
    return { id };
  });
  const payerList = op({ name: "list-payers", perm: ["dental.billing.view"] }, async (x) => ({ payers: (await x.c.query("select id, name, active, notes from payers where org_id=$1 order by name", [x.orgId])).rows }));
  const coverageSet = op({ name: "set-coverage", perm: [...BILL, "dental.front_desk"], write: true, entity: "coverage" }, async (x, i: Rec) => {
    const ref = ident(i.patientRef, "patientRef"); await row(x.c, "patients", x.orgId, ref);
    if (!(await x.c.query("select 1 from payers where org_id=$1 and id=$2 and active", [x.orgId, ident(i.payerId, "payerId")])).rowCount) throw notFound("payer");
    await x.c.query("insert into coverage(org_id,patient_ref,payer_id,member_id,policy_no,valid_to,relation) values($1,$2,$3,$4,$5,$6,$7) on conflict (org_id,patient_ref,payer_id) do update set member_id=$4, policy_no=$5, valid_to=$6, relation=$7",
      [x.orgId, ref, i.payerId, str(i.memberId, "memberId", 60), i.policyNo ? str(i.policyNo, "policyNo", 60) : null, i.validTo ? str(i.validTo, "validTo", 10) : null, oneOf(i.relation ?? "SELF", "relation", ["SELF", "SPOUSE", "CHILD", "PARENT", "OTHER"])]);
    return { id: `${ref}:${i.payerId}` };
  });
  const coverageList = op({ name: "list-coverage", perm: ["dental.billing.view"] }, async (x, i: { patientRef: string }) => ({ coverage: (await x.c.query("select c.*, p.name payer_name from coverage c join payers p on p.org_id=c.org_id and p.id=c.payer_id where c.org_id=$1 and c.patient_ref=$2", [x.orgId, i.patientRef])).rows }));
  const clDraft = op({ name: "draft-claim", perm: BILL, write: true, entity: "claim" }, async (x, i: Rec) => {
    const id = ident(i.claimId, "claimId"); const inv = (await row(x.c, "invoices", x.orgId, ident(i.invoiceId, "invoiceId"))).invoice as Invoice;
    const cov = (await x.c.query("select * from coverage where org_id=$1 and patient_ref=$2 and payer_id=$3", [x.orgId, inv.patientRef, ident(i.payerId, "payerId")])).rows[0] as Rec | undefined;
    if (!cov) throw new DomainError("COVERAGE_REQUIRED", "record the patient's coverage with this payer first");
    if (cov.valid_to && (cov.valid_to as Date).toISOString().slice(0, 10) < x.now.slice(0, 10)) throw new DomainError("COVERAGE_EXPIRED", "the recorded coverage has expired");
    const c = draftClaim(inv, { id, payerId: cov.payer_id, memberId: cov.member_id, ...(cov.policy_no ? { policyNo: cov.policy_no } : {}), ...(i.amountMinor !== undefined ? { amountMinor: num(i.amountMinor, "amountMinor") } : {}), at: x.now });
    await x.c.query("insert into claims(org_id,id,invoice_id,patient_ref,state,claim) values($1,$2,$3,$4,$5,$6)", [x.orgId, id, inv.id, inv.patientRef, c.state.state, JSON.stringify(c)]);
    return clView(await row(x.c, "claims", x.orgId, id));
  });
  const clDo = op({ name: "claim-event", perm: BILL, write: true, entity: "claim" }, async (x, i: Rec) => {
    const id = ident(i.claimId, "claimId"); const r = await row(x.c, "claims", x.orgId, id, true); checkRev(r, i.expectedRev);
    const e = oneOf(i.event, "event", ["submit", "approve", "approve_part", "deny", "resubmit", "settle"] as readonly ClaimEvent[]);
    const c = claimEvent(r.claim, e, ok(x), { ...(i.approvedMinor !== undefined ? { approvedMinor: num(i.approvedMinor, "approvedMinor") } : {}), ...(i.paidMinor !== undefined ? { paidMinor: num(i.paidMinor, "paidMinor") } : {}), ...(i.reason ? { reason: str(i.reason, "reason", 300) } : {}), ...(i.payerReference ? { payerReference: str(i.payerReference, "payerReference", 80) } : {}) });
    await x.c.query("update claims set claim=$3, state=$4, rv=rv+1 where org_id=$1 and id=$2", [x.orgId, id, JSON.stringify(c), c.state.state]);
    // mirror onto the per-item insurance machines of the plan (best effort: an item that is not in the matching state keeps its own)
    const map: Partial<Record<ClaimEvent, "claim" | "settle" | "deny">> = { submit: "claim", settle: "settle", deny: "deny" }; const ie = map[e];
    const inv = (await x.c.query("select invoice from invoices where org_id=$1 and id=$2", [x.orgId, c.invoiceId])).rows[0]?.invoice as Invoice | undefined;
    if (ie && inv?.planId) {
      const pr = (await x.c.query("select * from plans where org_id=$1 and id=$2 for update", [x.orgId, inv.planId])).rows[0] as Rec | undefined;
      if (pr) { let plan = pr.plan as TreatmentPlan; for (const itemId of c.itemIds) { try { plan = itemInsuranceEvent(plan, itemId, ie, { key: `${id}:${itemId}:${e}`, actor: x.p.userId, at: x.now }); } catch { /* keep */ } } await x.c.query("update plans set plan=$3, rv=rv+1 where org_id=$1 and id=$2", [x.orgId, inv.planId, JSON.stringify(plan)]); }
    }
    return clView(await row(x.c, "claims", x.orgId, id));
  });
  const clList = op({ name: "list-claims", perm: ["dental.billing.view"] }, async (x, i: { patientRef?: string; state?: string }) => ({ claims: (await x.c.query("select * from claims where org_id=$1 and ($2::text is null or patient_ref=$2) and ($3::text is null or state=$3) order by created_at desc limit 300", [x.orgId, i.patientRef ?? null, i.state ?? null])).rows.map((r) => clView(r as Rec)) }));

  // ---------------------------------------------------------------------------- dashboard and reports
  const dashboard = op({ name: "dashboard", perm: ["dental.view"] }, async (x) => {
    const q = async (sql: string, args: unknown[] = []) => (await x.c.query(sql, [x.orgId, ...args])).rows as Rec[];
    const today = x.now.slice(0, 10); const next = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
    const [a] = await q("select count(*)::int total, count(*) filter (where state='CHECKED_IN')::int waiting, count(*) filter (where state='IN_CHAIR')::int in_chair, count(*) filter (where state='COMPLETED')::int done, count(*) filter (where state='NO_SHOW')::int no_show from appointments where org_id=$1 and starts_at >= $2 and starts_at < $3", [today, next]);
    const [rc] = await q("select count(*) filter (where due_on < $2 and state in ('DUE','CONTACTED'))::int overdue, count(*) filter (where state in ('DUE','CONTACTED'))::int open from recalls where org_id=$1", [today]);
    const waiting = await q("select count(*)::int n from plans where org_id=$1 and clinical_state='ACCEPTED'");
    const quarantine = await q("select count(*)::int n from sterilizer_cycles where org_id=$1 and decision<>'RELEASED' and not recalled");
    const recalled = await q("select count(*)::int n from sterilizer_cycles where org_id=$1 and recalled");
    const wo = (await q("select work_order from work_orders where org_id=$1 and state not in ('FITTED','CANCELLED','CLOSED')")).map((r) => workOrderOverview(r.work_order, x.now));
    const [inv] = await q("select count(*) filter (where status='ISSUED')::int issued from invoices where org_id=$1");
    const [out] = await q("select coalesce(sum((select coalesce(sum((l->>'qty')::int*(l->>'unitMinor')::int-(l->>'discountMinor')::int),0) from jsonb_array_elements(invoice->'lines') l) - (select coalesce(sum(case when r->>'kind'='PAYMENT' then (r->>'amountMinor')::int else -(r->>'amountMinor')::int end),0) from jsonb_array_elements(invoice->'receipts') r)),0)::bigint due from invoices where org_id=$1 and status='ISSUED'");
    const [rm] = await q("select count(*) filter (where state='PENDING')::int pending, count(*) filter (where state='FAILED')::int failed from reminders where org_id=$1");
    return { date: today, appointments: a, recalls: rc, plansWaiting: waiting[0]?.n ?? 0, sterilization: { quarantined: quarantine[0]?.n ?? 0, recalled: recalled[0]?.n ?? 0 }, lab: { open: wo.length, overdue: wo.filter((w) => w.overdue).length },
      billing: { issuedInvoices: inv?.issued ?? 0, outstandingMinor: Number(out?.due ?? 0) }, reminders: rm };
  });
  /** Operational reports for a date range (UTC). Rates are shown with their denominators; a rate with a zero denominator is null, never 0 percent. */
  const reports = op({ name: "reports", perm: ["dental.admin", "dental.billing.view"] }, async (x, i: { from?: string; to?: string }) => {
    const from = i.from ?? new Date(Date.parse(x.now) - 30 * 86_400_000).toISOString(), to = i.to ?? x.now;
    const q = async (sql: string, args: unknown[] = []) => (await x.c.query(sql, [x.orgId, from, to, ...args])).rows as Rec[];
    const rate = (n: number, d: number) => ({ numerator: n, denominator: d, rate: d ? Math.round((n / d) * 1000) / 10 : null });
    const plans = await q("select clinical_state s, plan from plans where org_id=$1 and created_at >= $2 and created_at < $3");
    const presented = plans.filter((p) => !["DRAFT", "CANCELLED", "SUPERSEDED"].includes(p.s)).length; const accepted = plans.filter((p) => ["ACCEPTED", "IN_PROGRESS", "COMPLETED"].includes(p.s)).length; const completed = plans.filter((p) => p.s === "COMPLETED").length;
    const [ap = {} as Rec] = await q("select count(*)::int total, count(*) filter (where state='COMPLETED')::int done, count(*) filter (where state='NO_SHOW')::int no_show, count(*) filter (where state='CANCELLED')::int cancelled from appointments where org_id=$1 and starts_at >= $2 and starts_at < $3");
    const [util = {} as Rec] = await q("select coalesce(sum(extract(epoch from (ends_at - starts_at))/60),0)::int booked from chair_bookings where org_id=$1 and starts_at >= $2 and starts_at < $3 and active");
    const chairs = (await x.c.query("select count(*)::int n from chairs where org_id=$1 and status='ACTIVE'", [x.orgId])).rows[0].n as number; const cfg = await x.cfg();
    const days = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)); const capacity = chairs * days * (cfg.dayEndHour - cfg.dayStartHour) * 60;
    const wo = (await q("select work_order from work_orders where org_id=$1 and created_at >= $2 and created_at < $3")).map((r) => workOrderOverview(r.work_order, x.now));
    const [ster = {} as Rec] = await q("select count(*)::int total, count(*) filter (where decision='RELEASED')::int released from sterilizer_cycles where org_id=$1 and created_at >= $2 and created_at < $3");
    const [money] = await q("select coalesce(sum((select coalesce(sum((l->>'qty')::int*(l->>'unitMinor')::int-(l->>'discountMinor')::int),0) from jsonb_array_elements(invoice->'lines') l)),0)::bigint invoiced, coalesce(sum((select coalesce(sum(case when r->>'kind'='PAYMENT' then (r->>'amountMinor')::int else -(r->>'amountMinor')::int end),0) from jsonb_array_elements(invoice->'receipts') r)),0)::bigint collected from invoices where org_id=$1 and created_at >= $2 and created_at < $3 and status='ISSUED'");
    return { from, to, planAcceptance: rate(accepted, presented), planCompletion: rate(completed, accepted), noShow: rate(ap.no_show, ap.total), appointments: ap, chairUtilisation: rate(Math.min(util.booked, capacity), capacity),
      labRemakeRate: rate(wo.filter((w) => w.remakes > 0).length, wo.length), labOverdue: wo.filter((w) => w.overdue).length, sterilizationReleaseRate: rate(ster.released, ster.total), revenue: { currency: cfg.currency, invoicedMinor: Number(money?.invoiced ?? 0), collectedMinor: Number(money?.collected ?? 0) } };
  });
  /** CSV for the organisation's accountant (never submitted anywhere). Cells that start with a formula character are neutralised. */
  const csv = op({ name: "export-invoices-csv", perm: ["dental.billing.manage", "dental.admin"], audit: true, entity: "export" }, async (x, i: { from?: string; to?: string }) => {
    const rows = (await x.c.query("select number, patient_ref, status, invoice, created_at from invoices where org_id=$1 and created_at >= $2 and created_at < $3 order by number", [x.orgId, i.from ?? "1970-01-01", i.to ?? "2999-01-01"])).rows;
    const head = ["number", "date", "patient_ref", "status", "currency", "total_minor", "paid_minor", "balance_minor"];
    return { filename: "dental-invoices.csv", csv: [head, ...rows.map((r) => { const v = r.invoice as Invoice; return [r.number, (r.created_at as Date).toISOString().slice(0, 10), r.patient_ref, invoiceState(v), v.currency, invoiceTotal(v), paidNet(v), balance(v)]; })].map((l) => l.map(csvCell).join(",")).join("\n") + "\n" };
  });
  void planStatus; void patientPlanView;
  return { feeSet, catalogue, invDraft, invIssue, invPay: receipt("record-payment", "PAYMENT"), invRefund: receipt("record-refund", "REFUND"), invVoid, invGet, invList, payerSet, payerList, coverageSet, coverageList, clDraft, clDo, clList, dashboard, reports, csv, currentFees };
}
