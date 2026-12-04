// S10 consumables (engines inventoryCore): lots with expiry, FEFO, expired and quarantined lots never used, kits per procedure all-or-nothing (a shortfall is
// recorded, never blocks the exam), adjustments need a reason, the ledger is append-only, reorder suggestions from min/max.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, fullFlow, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "inv" }); });
after(async () => { await w.close(); });
const adm = () => who.admin(S.orgId), keeper = () => ({ ...who.admin(S.orgId), permissions: [...who.admin(S.orgId).permissions, "radiology.equipment.manage"] });

test("FEFO from the earliest-expiring usable lot; expired and quarantined lots are never used; adjustments need a reason; reorder below min", async () => {
  await w.app.defineStockItem(adm(), { sku: "contrast-100", name: "Iodinated contrast 100 mL (synthetic)", unit: "bottle", tracksLots: true, tracksExpiry: true, min: 5, max: 20 });
  await rejectsCode(w.app.receiveStock(keeper(), { sku: "contrast-100", qty: 4 }), "INVENTORY_LOT_REQUIRED");
  const late = await w.app.receiveStock(keeper(), { sku: "contrast-100", qty: 4, lotNo: "L-LATE", expiresOn: "2028-06-30", idempotencyKey: "recv-late-1" });
  const soon = await w.app.receiveStock(keeper(), { sku: "contrast-100", qty: 2, lotNo: "L-SOON", expiresOn: "2027-03-31", idempotencyKey: "recv-soon-1" });
  const old = await w.app.receiveStock(keeper(), { sku: "contrast-100", qty: 3, lotNo: "L-OLD", expiresOn: "2026-12-31", idempotencyKey: "recv-old-1" });
  assert.equal((await w.app.receiveStock(keeper(), { sku: "contrast-100", qty: 4, lotNo: "L-LATE", expiresOn: "2028-06-30", idempotencyKey: "recv-late-1" })).movements, 0, "a retried receipt posts nothing");
  const use = await w.app.consumeStock(who.tech(S.orgId), { sku: "contrast-100", qty: 3, idempotencyKey: "use-0001" });
  assert.deepEqual(use.used, [{ lotId: soon.lotId, qty: 2 }, { lotId: late.lotId, qty: 1 }], "the expired lot is skipped; earliest usable expiry first");
  await rejectsCode(w.app.setLotState(keeper(), late.lotId, "QUARANTINED", ""), "REASON_REQUIRED");
  await w.app.setLotState(keeper(), late.lotId, "QUARANTINED", "supplier recall notice (synthetic)");
  await assert.rejects(w.app.consumeStock(who.tech(S.orgId), { sku: "contrast-100", qty: 1, idempotencyKey: "use-0002" }), (e: any) => /^INVENTORY_/.test(e.code), "quarantined and expired lots are not usable");
  const ov = await w.app.stockOverview(who.reception(S.orgId)); assert.ok(ov.reorder.some((r: any) => r.sku === "contrast-100"), "below min: reorder suggested");
  const ex = await w.app.stockOverview(keeper(), { expire: true }); assert.equal(ex.expiredWrittenOff, 1); assert.equal(old.lotId.length > 0, true);
  await assert.rejects(w.db.system((c) => c.query("update stock_movements set qty=0 where org_id=$1", [S.orgId])), /append-only/);
});

test("kit per procedure: consumed all-or-nothing for the exam; a shortfall is recorded and never blocks the exam; kits are validated", async () => {
  await w.app.defineStockItem(adm(), { sku: "syringe", name: "Syringe (synthetic)", unit: "piece", tracksLots: false, tracksExpiry: false, min: 0, max: 100 });
  await w.app.receiveStock(keeper(), { sku: "syringe", qty: 1, idempotencyKey: "recv-syr-1" });
  await rejectsCode(w.app.setConfig(adm(), "inventory_kits", { "CT-HEAD": [{ sku: "syringe", qty: 0 }] }, "bad"), "INVALID_CONFIG");
  await w.app.setConfig(adm(), "inventory_kits", { "CT-HEAD": [{ sku: "syringe", qty: 1 }] }, "CT kit");
  const f1 = await fullFlow(w, S, { hh: "08" }); const k1 = await w.app.consumeKitForExam(who.tech(S.orgId), f1.examId); assert.equal(k1.used.length, 1);
  assert.equal((await w.app.consumeKitForExam(who.tech(S.orgId), f1.examId)).movements, 0, "the same exam's kit is never taken twice");
  const f2 = await fullFlow(w, S, { hh: "09" }); const k2 = await w.app.consumeKitForExam(who.tech(S.orgId), f2.examId); assert.equal((k2 as any).shortfall, true);
  assert.ok((await w.db.system((c) => c.query("select 1 from audit_log where org_id=$1 and action='KIT_SHORTFALL'", [S.orgId]))).rowCount);
});
