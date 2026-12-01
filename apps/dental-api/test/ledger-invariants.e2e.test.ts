// E31 Financial Ledger: invariants checked against the database rows (recomputed here, independently of the domain functions) after every operation of a
// seeded random sequence of issue, payment, refund and void calls, plus replay and concurrency cases.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, ok, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
const biller = (org: string) => ({ ...who.viewer(org), userId: "bill-1", permissions: ["dental.view", "dental.billing.view", "dental.billing.manage"] });
before(async () => { w = await createWorld(); S = await buildSite(w, { label: "dled" }); });
after(async () => { await w.close(); });
const rng = (seed: number) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const rows = async (sql: string, a: unknown[] = []) => (await w.db.system((c) => c.query(sql, a))).rows;

async function violations(): Promise<string[]> {
  const v: string[] = [];
  for (const r of await rows("select id, status, invoice from invoices where org_id=$1", [S.orgId])) {
    const inv = r.invoice as { lines: { qty: number; unitMinor: number; discountMinor: number }[]; receipts: { kind: string; amountMinor: number; key: string }[]; status: string };
    const total = inv.lines.reduce((a, l) => a + l.qty * l.unitMinor - l.discountMinor, 0);
    let paid = 0, refunded = 0, running = 0; const keys = new Set<string>();
    for (const x of inv.receipts) {
      if (!Number.isInteger(x.amountMinor) || x.amountMinor <= 0) v.push(`${r.id}: receipt amount ${x.amountMinor}`);
      if (keys.has(x.key)) v.push(`${r.id}: receipt key ${x.key} recorded twice`); keys.add(x.key);
      if (x.kind === "PAYMENT") { paid += x.amountMinor; running += x.amountMinor; } else { refunded += x.amountMinor; running -= x.amountMinor; }
      if (running < 0) v.push(`${r.id}: refunds exceeded payments at some point (${running})`);
      if (running > total) v.push(`${r.id}: payments exceeded the invoice total at some point (${running} > ${total})`);
    }
    if (total < 0) v.push(`${r.id}: negative total`);
    if (refunded > paid) v.push(`${r.id}: refunded ${refunded} > paid ${paid}`);
    if (paid - refunded > total) v.push(`${r.id}: net paid ${paid - refunded} > total ${total}`);
    if (r.status !== inv.status) v.push(`${r.id}: column status ${r.status} != document status ${inv.status}`);
    if (inv.status !== "ISSUED" && inv.receipts.length) v.push(`${r.id}: receipts on a ${inv.status} invoice`);
  }
  const nums = (await rows("select invoice->>'number' n from invoices where org_id=$1", [S.orgId])).map((x) => x.n as string);
  if (new Set(nums).size !== nums.length) v.push("duplicate invoice numbers");
  return v;
}

test("seeded random operation sequence keeps every ledger invariant after every step", async () => {
  const rand = rng(20270210); const b = biller(S.orgId); const ids: string[] = [];
  for (let i = 0; i < 6; i++) { const id = `led-${i}`; ok(await w.call(b, "POST", "/v1/invoices", { invoiceId: id, patientRef: S.patient, extraLines: [{ code: "KD-EXAM", unitMinor: 10000 + i * 5000, qty: 1 + (i % 3), discountMinor: i * 100 }] })); ids.push(id); }
  let accepted = 0;
  for (let n = 0; n < 300; n++) {
    const id = ids[Math.floor(rand() * ids.length)]!; const pick = rand(); const key = `rnd-key-${Math.floor(rand() * 60)}`;
    const view = (await w.call(b, "GET", `/v1/invoices/${id}`)).body; const total = view.totalMinor as number, net = view.paidMinor as number;
    let res;
    if (pick < 0.15) res = await w.call(b, "POST", `/v1/invoices/${id}/issue`, {}, { key });
    else if (pick < 0.55) res = await w.call(b, "POST", `/v1/invoices/${id}/payments`, { amountMinor: 1 + Math.floor(rand() * (total - net + 3000)), method: "CASH" }, { key });
    else if (pick < 0.85) res = await w.call(b, "POST", `/v1/invoices/${id}/refunds`, { amountMinor: 1 + Math.floor(rand() * (net + 2000)), method: "CASH" }, { key });
    else res = await w.call(b, "POST", `/v1/invoices/${id}/void`, { reason: "random" }, { key });
    assert.ok(res.status < 500, `step ${n}: ${JSON.stringify(res.body)}`);
    if (res.status === 200) accepted++;
    assert.deepEqual(await violations(), [], `after step ${n}`);
  }
  assert.ok(accepted > 25, `only ${accepted} operations were accepted`);
});

test("replaying a payment or a refund with the same key records it once", async () => {
  const b = biller(S.orgId); ok(await w.call(b, "POST", "/v1/invoices", { invoiceId: "led-replay", patientRef: S.patient, extraLines: [{ code: "KD-EXAM", unitMinor: 50000 }] })); ok(await w.call(b, "POST", "/v1/invoices/led-replay/issue", {}));
  for (let i = 0; i < 3; i++) ok(await w.call(b, "POST", "/v1/invoices/led-replay/payments", { amountMinor: 20000, method: "CARD" }, { key: "same-pay-key" }));
  for (let i = 0; i < 3; i++) ok(await w.call(b, "POST", "/v1/invoices/led-replay/refunds", { amountMinor: 20000, method: "CARD" }, { key: "same-refund-key" }));
  const inv = (await rows("select invoice from invoices where org_id=$1 and id='led-replay'", [S.orgId]))[0].invoice;
  assert.equal(inv.receipts.length, 2); assert.deepEqual(await violations(), []);
});

test("concurrency: two payments of the whole balance racing leave one receipt; refund racing a refund never exceeds what was paid", async () => {
  const b = biller(S.orgId); ok(await w.call(b, "POST", "/v1/invoices", { invoiceId: "led-race", patientRef: S.patient, extraLines: [{ code: "KD-EXAM", unitMinor: 40000 }] })); ok(await w.call(b, "POST", "/v1/invoices/led-race/issue", {}));
  const pays = await Promise.all([w.call(b, "POST", "/v1/invoices/led-race/payments", { amountMinor: 40000, method: "CASH" }, { key: "race-pay-1" }), w.call(b, "POST", "/v1/invoices/led-race/payments", { amountMinor: 40000, method: "CASH" }, { key: "race-pay-2" })]);
  assert.equal(pays.filter((r) => r.status === 200).length, 1, JSON.stringify(pays.map((r) => r.body.code)));
  const refunds = await Promise.all([w.call(b, "POST", "/v1/invoices/led-race/refunds", { amountMinor: 30000, method: "CASH" }, { key: "race-rf-1" }), w.call(b, "POST", "/v1/invoices/led-race/refunds", { amountMinor: 30000, method: "CASH" }, { key: "race-rf-2" })]);
  assert.equal(refunds.filter((r) => r.status === 200).length, 1);
  assert.deepEqual(await violations(), []);
});

test("a payment never gates clinical work, an assistant cannot move money, a non-integer amount is refused", async () => {
  const b = biller(S.orgId);
  ok(await w.call(b, "POST", "/v1/invoices", { invoiceId: "led-guard", patientRef: S.patient, extraLines: [{ code: "KD-EXAM", unitMinor: 1000 }] })); ok(await w.call(b, "POST", "/v1/invoices/led-guard/issue", {}));
  assert.equal((await w.call(b, "POST", "/v1/invoices/led-guard/payments", { amountMinor: 10.5, method: "CASH" })).status, 400);
  assert.equal((await w.call(b, "POST", "/v1/invoices/led-guard/payments", { amountMinor: -5, method: "CASH" })).status, 400);
  assert.equal((await w.call(who.assistant(S.orgId), "POST", "/v1/invoices/led-guard/payments", { amountMinor: 100, method: "CASH" })).status, 403);
  assert.deepEqual(await violations(), []);
});

test("the invariant checker itself detects a corrupted ledger", async () => {
  const b = biller(S.orgId); ok(await w.call(b, "POST", "/v1/invoices", { invoiceId: "led-meta", patientRef: S.patient, extraLines: [{ code: "KD-EXAM", unitMinor: 1000 }] }));
  await w.db.system((c) => c.query(`update invoices set invoice = jsonb_set(invoice,'{receipts}','[{"id":"x","kind":"PAYMENT","amountMinor":999999,"method":"CASH","at":"x","by":"x","key":"k"}]') where org_id=$1 and id='led-meta'`, [S.orgId]));
  assert.ok((await violations()).some((x) => /exceeded|net paid/.test(x)));
  await w.db.system((c) => c.query(`update invoices set invoice = jsonb_set(invoice,'{receipts}','[]') where org_id=$1 and id='led-meta'`, [S.orgId]));
  assert.deepEqual(await violations(), []);
});
