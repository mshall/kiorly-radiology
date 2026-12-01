// E31 Financial Ledger: invariants that must hold after every money operation, checked against the database (never against the API's own answer),
// over a seeded random sequence of deposits, payments, retries, refunds, voids and invoices, plus concurrency and replay cases.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "ledger" }); await w.app.setConfig(who.kiorly(S.orgId), "walk_in_modalities", ["US", "CT"], "walk-ins for the ledger test"); });
after(async () => { await w.close(); });

const q = async (sql: string, a: unknown[] = []) => (await w.db.system((c) => c.query(sql, a))).rows;
const rng = (seed: number) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
let slotNo = 0;
const book = async (service = "us"): Promise<string> => {
  const day = 12 + Math.floor(slotNo / 12); const min = (slotNo % 12) * 60; slotNo++;
  const start = new Date(Date.UTC(2027, 0, day, 6 + Math.floor(min / 60), min % 60)).toISOString(); const end = new Date(Date.parse(start) + 30 * 60000).toISOString();
  const r = await w.app.createBooking(who.reception(S.orgId), { serviceId: service === "us" ? S.usService : S.ctService, patientKey: S.patientKey, equipmentId: service === "us" ? S.us : S.ct, start, end });
  return r.bookingId;
};

/** Every invariant, evaluated from the rows. Returns the violations (empty = the ledger is sound). */
async function violations(): Promise<string[]> {
  const v: string[] = [];
  for (const p of await q("select * from payments where org_id=$1", [S.orgId])) {
    const amount = Number(p.amount_minor), paid = Number(p.paid_minor), ref = Number(p.refunded_minor);
    if (!(0 <= ref && ref <= paid && paid <= amount)) v.push(`payment ${p.id}: need 0 <= refunded(${ref}) <= paid(${paid}) <= amount(${amount})`);
    if (p.state === "UNPAID" && paid !== 0) v.push(`payment ${p.id}: UNPAID with paid ${paid}`);
    if (p.state === "PAID" && paid !== amount) v.push(`payment ${p.id}: PAID but paid ${paid} != amount ${amount}`);
    if (p.state === "DEPOSIT_PAID" && paid <= 0) v.push(`payment ${p.id}: DEPOSIT_PAID with nothing paid`);
    if (p.state === "REFUNDED" && ref !== paid) v.push(`payment ${p.id}: REFUNDED but refunded ${ref} != paid ${paid}`);
    if (p.state === "PARTIALLY_REFUNDED" && !(ref > 0 && ref < paid)) v.push(`payment ${p.id}: PARTIALLY_REFUNDED with refunded ${ref} of ${paid}`);
    if (["FAILED", "UNPAID"].includes(p.state) && ref !== 0) v.push(`payment ${p.id}: refund recorded in state ${p.state}`);
  }
  for (const r of await q("select i.id, i.number, i.total_minor, coalesce(sum(c.amount_minor),0) s, count(c.id) n from invoices i left join charge_items c on c.invoice_id=i.id and c.status='INVOICED' where i.org_id=$1 group by i.id", [S.orgId]))
    if (Number(r.total_minor) !== Number(r.s) || Number(r.n) < 1) v.push(`invoice ${r.number}: total ${r.total_minor} != sum of its charges ${r.s} (${r.n} charges)`);
  for (const c of await q("select * from charge_items where org_id=$1", [S.orgId])) {
    if ((c.status === "INVOICED") !== (c.invoice_id !== null)) v.push(`charge ${c.id}: status ${c.status} with invoice_id ${c.invoice_id}`);
    if (c.status === "VOIDED" && !c.void_reason) v.push(`charge ${c.id}: voided without a reason`);
    if (Number(c.amount_minor) < 0) v.push(`charge ${c.id}: negative amount`);
  }
  const nums = (await q("select number from invoices where org_id=$1 order by issued_at, number", [S.orgId])).map((r) => r.number as string);
  if (new Set(nums).size !== nums.length) v.push("duplicate invoice numbers");
  const seq = Number((await q("select invoice_seq from organizations where id=$1", [S.orgId]))[0].invoice_seq);
  if (seq !== nums.length) v.push(`invoice sequence ${seq} != invoices issued ${nums.length} (a gap or a lost number)`);
  const net = Number((await q("select coalesce(sum(paid_minor - refunded_minor),0) n from payments where org_id=$1", [S.orgId]))[0].n);
  const summary = (await w.app.financeSummary(who.admin(S.orgId))).reduce((s: number, r: any) => s + Number(r.net_minor), 0);
  if (summary !== net) v.push(`finance summary ${summary} != paid - refunded ${net}`);
  return v;
}

test("seeded random operation sequence keeps every ledger invariant after every step", async () => {
  const rand = rng(20270111); const rec = who.reception(S.orgId), fin = { ...who.admin(S.orgId), permissions: ["radiology.finance.view", "radiology.register"] };
  const bookings: string[] = []; for (let i = 0; i < 14; i++) bookings.push(await book(i % 3 === 0 ? "ct" : "us"));
  let ops = 0;
  for (let n = 0; n < 160; n++) {
    const b = bookings[Math.floor(rand() * bookings.length)]!; const pick = rand(); const key = `k${Math.floor(rand() * 40)}`;
    try {
      if (pick < 0.3) await w.app.pay(rec, b, rand() < 0.5 ? "DEPOSIT" : "CASH", key);
      else if (pick < 0.45) await w.app.pay(rec, b, "ONLINE", key);
      else if (pick < 0.75) { const p = (await q("select paid_minor, refunded_minor from payments where booking_id=$1", [b]))[0]; await w.app.refund(fin, b, 1 + Math.floor(rand() * (Number(p.paid_minor) + 2000)), key); }
      else if (pick < 0.85) { const ch = await q("select id from charge_items where booking_id=$1 and status='CAPTURED'", [b]); if (ch[0]) await w.app.voidCharge(fin, ch[0].id, "random void"); }
      else await w.app.issueInvoice(fin, b);
      ops++;
    } catch (e) { assert.ok((e as { code?: string }).code, `unexpected crash: ${(e as Error).message}`); }
    if (rand() < 0.2) w.pay.failNext = true;
    const bad = await violations(); assert.deepEqual(bad, [], `after step ${n}`);
  }
  assert.ok(ops > 40, `only ${ops} operations succeeded`);
});

test("charges: one per exam; an invoice covers exactly the captured charges; voided charges are never invoiced; reissue is a replay", async () => {
  const f = await (await import("./helpers.ts")).fullFlow(w, S, { hh: "13" });
  const fin = { ...who.admin(S.orgId), permissions: ["radiology.finance.view"] };
  const charges = await q("select * from charge_items where exam_id=$1", [f.examId]); assert.equal(charges.length, 1);
  const inv = await w.app.issueInvoice(fin, f.bookingId); assert.equal(inv.totalMinor, Number(charges[0].amount_minor));
  const again = await w.app.issueInvoice(fin, f.bookingId); assert.equal(again.replayed, true); assert.equal(again.invoiceId, inv.invoiceId);
  await rejectsCode(w.app.voidCharge(fin, charges[0].id, "too late"), "INVALID_TRANSITION");
  assert.deepEqual(await violations(), []);
});

test("a replayed refund (same idempotency key) is answered as a replay, never as an error and never twice", async () => {
  const b = await book("ct"); const rec = who.reception(S.orgId), fin = { ...who.admin(S.orgId), permissions: ["radiology.finance.view"] };
  await w.app.pay(rec, b, "CASH", "full-1"); const sentBefore = w.pay.refunds.length;
  const first = await w.app.refund(fin, b, 120000, "rf-1"); assert.equal(first.state, "REFUNDED");
  const second = await w.app.refund(fin, b, 120000, "rf-1"); assert.equal(second.state, "REFUNDED");
  assert.equal(Number((await q("select refunded_minor from payments where booking_id=$1", [b]))[0].refunded_minor), 120000);
  assert.equal(w.pay.refunds.length, sentBefore, "an offline payment has no PSP charge, so nothing is sent to the PSP");
  assert.deepEqual(await violations(), []);
});

test("concurrency: two refunds racing for more than was paid, and two payments racing, leave a sound ledger", async () => {
  const b = await book("ct"); const rec = who.reception(S.orgId), fin = { ...who.admin(S.orgId), permissions: ["radiology.finance.view"] };
  await w.app.pay(rec, b, "CASH", "race-pay");
  const res = await Promise.allSettled([w.app.refund(fin, b, 80000, "race-r1"), w.app.refund(fin, b, 80000, "race-r2")]);
  assert.equal(res.filter((r) => r.status === "fulfilled").length, 1, "only one of two 80000 refunds of a 120000 payment may succeed");
  const b2 = await book("ct");
  const pays = await Promise.allSettled([w.app.pay(rec, b2, "CASH", "p-a"), w.app.pay(rec, b2, "DEPOSIT", "p-b")]);
  assert.ok(pays.some((r) => r.status === "fulfilled"));
  assert.deepEqual(await violations(), []);
});

test("a failed PSP charge records no money; a refund of an unpaid booking is refused", async () => {
  const b = await book("us"); const rec = who.reception(S.orgId), fin = { ...who.admin(S.orgId), permissions: ["radiology.finance.view"] };
  w.pay.failNext = true; const r = await w.app.pay(rec, b, "ONLINE", "fail-1"); assert.equal(r.state, "FAILED");
  assert.equal(Number((await q("select paid_minor from payments where booking_id=$1", [b]))[0].paid_minor), 0);
  await rejectsCode(w.app.refund(fin, b, 100, "rf-none"), "REFUND_EXCEEDS_PAID");
  assert.deepEqual(await violations(), []);
});

test("the invariant checker detects a corrupted ledger, and the database refuses arithmetic that cannot be true", async () => {
  const b = await book("us"); await w.app.pay(who.reception(S.orgId), b, "CASH", "meta-1");
  await assert.rejects(w.db.system((c) => c.query("update payments set refunded_minor = paid_minor + 5 where booking_id=$1", [b])), (e: any) => e.code === "INVALID_INPUT", "the CHECK constraint refuses a refund above the payment");
  await w.db.system((c) => c.query("update payments set state='REFUNDED' where booking_id=$1", [b])); // a state the amounts do not support (the machine forbids it, the column does not)
  assert.ok((await violations()).some((x) => /REFUNDED but refunded/.test(x)));
  await w.db.system((c) => c.query("update payments set state='PAID' where booking_id=$1", [b]));
  assert.deepEqual(await violations(), []);
});
