// Six synthetic months of an imaging centre: performed examinations and their charges, spread over the months; revenue by month, the
// profitability report and the finance figures must all come out of the same records. Synthetic data.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, fullFlow, who } from "./helpers.ts";
import type { Site, World } from "./helpers.ts";

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "sim" }); });
after(async () => { await w.close(); });

test("six synthetic months reconcile", async () => {
  const months = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"];
  for (let k = 0; k < months.length; k++) await fullFlow(w, S, { hh: String(9 + k).padStart(2, "0"), until: "acquired" });
  const charges = (await w.db.system(async (c) => (await c.query("select id from charge_items where org_id=$1 and status<>'VOIDED' order by id", [S.orgId])).rows)) as { id: string }[];
  assert.ok(charges.length >= months.length, `expected a charge for each examination, got ${charges.length}`);
  // the ledger is append-only by design; only this test, to place synthetic history in past months, lifts the guard and puts it back
  await w.db.system(async (c) => {
    await c.query("alter table ledger_entries disable trigger user");
    for (let i = 0; i < charges.length; i++) {
      const at = `${months[i % months.length]}-15T10:00:00Z`;
      await c.query("update charge_items set created_at=$2 where id=$1", [charges[i]!.id, at]);
      await c.query("update ledger_entries set created_at=$2 where source_type='charge' and source_id=$1", [charges[i]!.id, at]);
    }
    await c.query("alter table ledger_entries enable trigger user");
  });
  const fin = { ...who.admin(S.orgId), permissions: [...who.admin(S.orgId).permissions, "radiology.finance.view"] };
  let total = 0;
  for (const month of months) {
    const q = { from: `${month}-01`, to: `${month}-28` };
    const booked = (await w.db.system(async (c) => (await c.query("select coalesce(sum(amount_minor),0)::bigint v from charge_items where org_id=$1 and status<>'VOIDED' and created_at between $2 and $3", [S.orgId, `${q.from}T00:00:00Z`, `${q.to}T23:59:59Z`])).rows[0])) as { v: string };
    const report = (await w.app.financeProfitability(fin, { by: "examination", ...q })) as { rows: { revenueMinor: number }[] };
    const figures = await w.app.financeIntelligence(fin, q);
    const revenue = report.rows.reduce((a, r) => a + r.revenueMinor, 0);
    assert.ok(revenue > 0, month);
    assert.equal(revenue, Number(booked.v), `${month}: profitability and charges`);
    assert.equal(figures.metrics.find((x) => x.id === "revenue.booked")!.value, revenue, `${month}: ledger and charges`);
    total += revenue;
  }
  const whole = await w.app.financeIntelligence(fin, { from: "2026-01-01", to: "2026-06-30" });
  assert.equal(whole.metrics.find((x) => x.id === "revenue.booked")!.value, total, "the months add up to the half year");
});
