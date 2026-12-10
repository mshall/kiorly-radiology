// Financial Intelligence and Command Center: figures agree with the rows behind them, unknown stays unknown, access and tenancy hold. Synthetic data only.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, fullFlow, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site; let examId: string;
before(async () => {
  w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "fin" });
  const f = await fullFlow(w, S, { hh: "09" }); examId = f.examId; await w.app.releaseReport(f.rad, f.reportId);
});
after(async () => { await w.close(); });
const Q = { from: "2020-01-01", to: "2035-12-31" };
const get = async (orgId = S.orgId, q = Q) => w.app.financeIntelligence(who.admin(orgId), q);
const m = (r: Awaited<ReturnType<typeof get>>, id: string) => r.metrics.find((x) => x.id === id)!;
const rowsSum = async (id: string) => (await w.app.financeDrilldown(who.admin(S.orgId), id, Q)).rows.reduce((s: number, x: Record<string, unknown>) => s + Number(x.amount_minor), 0);

test("every metric carries formula, basis, source, period, freshness and kind, and money figures equal the sum of their drill-down rows", async () => {
  const r = await get();
  for (const x of r.metrics) { assert.ok(x.formula && x.source && x.basis && x.period, x.id); assert.equal(x.value === null, x.kind === "UNKNOWN", `${x.id}: unknown means no value`); }
  assert.ok(m(r, "revenue.booked").value! > 0, "the completed examination was charged");
  for (const id of ["revenue.booked", "cash.collected", "receivables.patient", "receivables.insurance"]) assert.equal(await rowsSum(id), m(r, id).value, id);
  assert.equal(m(r, "receivables.patient").value, m(r, "revenue.booked").value! - m(r, "cash.collected").value!);
  assert.ok(!JSON.stringify(await w.app.financeDrilldown(who.admin(S.orgId), "receivables.patient", Q)).includes("patient_name"));
});

test("unknown stays unknown: no opening hours means no utilisation, and an unpriced consumable makes cost and margin unknown", async () => {
  const before = await get();
  assert.deepEqual([m(before, "cost.consumables").value, m(before, "margin.after_consumables").value], [null, null], "no stock recorded is not zero cost");
  assert.deepEqual([m(before, "equipment.utilisation").value, m(before, "equipment.utilisation").kind], [null, "UNKNOWN"]);
  await w.db.system(async (c) => {
    await c.query("insert into stock_items(org_id,sku,name,unit,tracks_lots,tracks_expiry,min_qty,max_qty,unit_cost_minor) values($1,'GEL','Gel','ml',false,false,0,100,50),($1,'CONTRAST','Contrast','ml',false,false,0,100,null)", [S.orgId]);
    const use = (sku: string, key: string) => c.query("insert into stock_movements(org_id,lot_id,sku,location_ref,kind,qty,at,by_ref,procedure_ref,idempotency_key) values($1,'l1',$2,'room','CONSUME',-4,$3,'tech',$4,$5)", [S.orgId, sku, "2027-01-11T10:00:00Z", examId, key]);
    await use("GEL", "k1");
  });
  const priced = await get();
  assert.deepEqual([m(priced, "cost.consumables").value, m(priced, "cost.consumables").kind], [200, "ESTIMATED"]);
  assert.equal(m(priced, "margin.after_consumables").value, m(priced, "revenue.booked").value! - 200);
  await w.db.system((c) => c.query("insert into stock_movements(org_id,lot_id,sku,location_ref,kind,qty,at,by_ref,idempotency_key) values($1,'l2','CONTRAST','room','CONSUME',-10,'2027-01-11T10:00:00Z','tech','k2')", [S.orgId]));
  const mixed = await get();
  const cost = m(mixed, "cost.consumables");
  assert.deepEqual([cost.value, cost.kind, cost.knownPartMinor, cost.coverage], [null, "UNKNOWN", 200, { known: 1, total: 2 }]);
  assert.equal(m(mixed, "margin.after_consumables").value, null);
});

test("open claims are receivable: estimated until the payer agrees an amount, and nothing outside the open states is counted", async () => {
  const put = (id: string, status: string, data: Record<string, unknown>) => w.db.system((c) => c.query("insert into insurance_claims(org_id,id,idempotency_key,patient_key,status,data,updated_at) values($1,$2,$2,$3,$4,$5,now()) on conflict (org_id,id) do update set status=$4, data=$5", [S.orgId, id, S.patientKey, status, JSON.stringify({ currency: "EGP", ...data })]));
  await put("c1", "SUBMITTED", { totalMinor: 1000 }); await put("c2", "REJECTED", { totalMinor: 9999 });
  let x = m(await get(), "receivables.insurance"); assert.deepEqual([x.value, x.kind], [1000, "ESTIMATED"]);
  await put("c1", "PARTIALLY_APPROVED", { totalMinor: 1000, approvedMinor: 700, paidMinor: 100 });
  x = m(await get(), "receivables.insurance"); assert.deepEqual([x.value, x.kind], [600, "ACTUAL"]);
});

test("finance needs the finance permission, bad dates are refused, and another organisation sees none of it", async () => {
  await rejectsCode(w.app.financeIntelligence(who.reception(S.orgId), Q), "FORBIDDEN");
  await rejectsCode(w.app.financeDrilldown(who.tech(S.orgId), "revenue.booked", Q), "FORBIDDEN");
  await rejectsCode(get(S.orgId, { from: "2027-02-01", to: "2027-01-01" }), "DATE_INVALID");
  await rejectsCode(w.app.financeDrilldown(who.admin(S.orgId), "nope", Q), "NOT_FOUND");
  const other = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "fin2" });
  const r = await get(other.orgId);
  for (const id of ["revenue.booked", "cash.collected", "receivables.patient", "receivables.insurance"]) assert.equal(m(r, id).value, 0, id);
  assert.equal(m(r, "cost.consumables").value, null);
});

test("the command center counts what is waiting, in the person's departments only, without money or names", async () => {
  const all = await w.app.commandCenter(who.admin(S.orgId));
  assert.deepEqual(all.tiles.map((t) => [t.id, t.value >= 0]), ["studiesOnHold", "identityOrSafetyHold", "transferFailed", "criticalUnacknowledged", "equipmentOutOfService", "referralsToBook", "examsToday", "awaitingScreening", "awaitingReport", "archiveTestFailed"].map((id) => [id, true]));
  assert.ok(Object.values(all.examsByState).reduce((a: number, b) => a + Number(b), 0) >= 1);
  const none = await w.app.commandCenter(who.tech(S.orgId, { departmentIds: ["elsewhere"] }));
  assert.deepEqual(none.examsByState, {});
  assert.ok(!/minor|patient/i.test(JSON.stringify(all)));
});

test("a saved command center layout cannot hide a safety tile and belongs to one person", async () => {
  const admin = who.admin(S.orgId), other = who.tech(S.orgId);
  await assert.rejects(w.app.saveCommandCenterLayout(admin, { hidden: ["criticalUnacknowledged"] }), /cannot be hidden/);
  await w.app.saveCommandCenterLayout(admin, { order: ["examsToday"], hidden: ["transferFailed"] });
  const mine = (await w.app.commandCenter(admin)).tiles;
  assert.equal(mine[0]!.id, "examsToday");
  assert.equal(mine.find((t) => t.id === "transferFailed")!.hidden, true);
  assert.equal((await w.app.commandCenter(other)).tiles[0]!.id, "studiesOnHold");
  await w.app.saveCommandCenterLayout(admin, {});
  assert.equal((await w.app.commandCenter(admin)).tiles[0]!.id, "studiesOnHold");
});

test("profitability adds the reading fee and equipment cost only at rates the centre set", async () => {
  const admin = who.admin(S.orgId);
  const rows = async () => (await w.app.financeProfitability(admin, { ...Q, by: "branch" })).rows;
  for (const r of await rows()) assert.deepEqual([r.readingFeeMinor, r.equipmentCostMinor, r.contributionMinor], [null, null, null]);
  await w.app.setConfig(admin, "cost_inputs", { readingFeeMinor: { default: 500 }, equipmentCostMinor: { default: 700 } }, "rates agreed with the owner");
  const priced = await rows();
  assert.ok(priced.length);
  for (const r of priced) assert.deepEqual([r.readingFeeMinor, r.equipmentCostMinor], [500 * r.examinations, 700 * r.examinations]);
});
