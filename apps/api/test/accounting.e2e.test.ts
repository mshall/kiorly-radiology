import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildSite, createWorld, who } from "./helpers.ts";
import type { Site, World } from "./helpers.ts";
import { rateFor } from "../src/cost-inputs.ts";

let w: World, S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false }); });
after(async () => { await w.close(); });

test("profitability groups charges and refuses an unknown grouping", async () => {
  const admin = who.admin(S.orgId);
  for (const by of ["examination", "branch", "payer"]) assert.ok(Array.isArray((await w.app.financeProfitability(admin, { by })).rows));
  await assert.rejects(w.app.financeProfitability(admin, { by: "colour" }), /examination, branch or payer/);
});

test("the cut-over month can be set and removed only while it has not started", async () => {
  const admin = who.admin(S.orgId);
  assert.deepEqual(await w.app.setCutover(admin, { startsOn: "2099-01-01" }), { cutover: "2099-01-01" });
  assert.deepEqual(await w.app.setCutover(admin, { startsOn: null }), { cutover: null });
  await assert.rejects(w.app.setCutover(admin, { startsOn: "2020-01-01" }), /not started/);
});

test("the journal is off without a cut-over date; then it follows the ledger, and a refund needs a second person", async () => {
  const admin = who.admin(S.orgId), desk = who.reception(S.orgId);
  const patient = await w.app.registerPatient(desk, { fullName: "Journal Test Person", dob: "1980-01-01", sex: "F" });
  const booking = await w.db.tenant(S.orgId, async (c) => {
    const id = `bk_${randomUUID().slice(0, 8)}`;
    await c.query("insert into payments(id,org_id,booking_id,state,state_version,amount_minor) values($1,$2,$3,'UNPAID',0,50000)", [randomUUID(), S.orgId, id]);
    return id;
  });
  assert.ok(patient.patientKey);
  await w.app.pay(desk, booking, "CASH", "journal-pay-1");
  const month = new Date().toISOString().slice(0, 7);
  assert.equal((await w.app.accountingJournal(admin, { month })).status, "NOT_ENABLED");
  await w.db.system((c) => c.query(`insert into accounting_cutover(org_id, starts_on, set_by) values ('${S.orgId}', '${month}-01', 'test')`));
  const j = await w.app.accountingJournal(admin, { month });
  assert.equal(j.status, "ENABLED");
  const net = (j as { netDebitByAccountMinor: Record<string, Record<string, number>> }).netDebitByAccountMinor.EGP!;
  assert.deepEqual([net.CASH, net.CUSTOMER_DEPOSITS, net.REVENUE], [50000, -50000, undefined]);
  await assert.rejects(w.app.refund(admin, booking, 50000, "journal-refund"), /different person/);
  const asked = await w.app.requestRefund(admin, booking, { amountMinor: 50000, reason: "cancelled by patient" });
  await assert.rejects(w.app.approveRefund(admin, asked.id), /cannot approve/);
  assert.deepEqual((await w.app.openRefundRequests(admin)).map((r) => [r.id, r.mine, r.approved]), [[asked.id, true, false]]);
  await w.app.approveRefund({ ...admin, userId: "second-person" }, asked.id);
  await w.app.refund(admin, booking, 50000, "journal-refund");
  const after_ = await w.app.accountingJournal(admin, { month }) as { netDebitByAccountMinor: Record<string, Record<string, number>>; exceptions: unknown[] };
  assert.deepEqual([after_.netDebitByAccountMinor.EGP!.CASH, after_.exceptions.length], [0, 0]);
});

test("the centre's own cost rates are validated, and without them the cost stays unknown", async () => {
  const admin = who.admin(S.orgId);
  await assert.rejects(w.app.setConfig(admin, "cost_inputs", { readingFeeMinor: { default: -1 } }, "test"), /zero or more/);
  await assert.rejects(w.app.setConfig(admin, "cost_inputs", { salaries: {} }, "test"), /unknown cost input/);
  await w.app.setConfig(admin, "cost_inputs", { readingFeeMinor: { default: 5000 }, equipmentCostMinor: { CT: 20000 } }, "test");
  assert.equal(rateFor({ default: 5000, CT: 9 }, "CT"), 9);
  assert.equal(rateFor({ CT: 20000 }, "MR"), null);
});
