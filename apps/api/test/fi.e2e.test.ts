// Shared Financial Intelligence in Radiology: flag OFF, permissions, tenancy, reconciliation with the product's own figure, and one action through its life. Synthetic data.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, fullFlow, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site; let O: Site;
const Q = { from: "2020-01-01", to: "2035-12-31" };
const flagOn = (orgId: string) => w.db.system((c) => c.query("insert into config_versions(org_id,key,version,value,created_by) values($1,'flags',(select coalesce(max(version),0)+1 from config_versions where org_id=$1 and key='flags'),$2,'test')",
  [orgId, JSON.stringify({ enabled: ["radiology.financial_intelligence"], gateEvidence: { "radiology.financial_intelligence": "test fixture" } })]));
before(async () => {
  w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "fi" });
  O = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "fio" });
  const f = await fullFlow(w, S, { hh: "09" }); await w.app.releaseReport(f.rad, f.reportId);
});
after(async () => { await w.close(); });
const metric = (r: any, id: string) => r.sections.howIsBusiness.find((m: any) => m.id === id);

test("OFF by default: every operation answers FEATURE_DISABLED", async () => {
  const p = who.admin(S.orgId);
  for (const op of [() => w.app.fiCommandCenter(p, Q), () => w.app.fiRefresh(p, Q), () => w.app.fiActions(p), () => w.app.fiActionEvents(p, "x")]) await rejectsCode(op(), "FEATURE_DISABLED");
  assert.deepEqual(await w.app.fiDailyTick(), { organisations: 0 });
});

test("finance permission only, whole-branch users only, and the figures agree with the product's own", async () => {
  await flagOn(S.orgId); await flagOn(O.orgId);
  const admin = who.admin(S.orgId);
  await rejectsCode(w.app.fiCommandCenter(who.reception(S.orgId), Q), "FORBIDDEN");
  await rejectsCode(w.app.fiCommandCenter({ ...admin, departmentIds: ["d1"] }, Q), "DEPARTMENT_FORBIDDEN");
  await rejectsCode(w.app.fiCommandCenter(admin, { ...Q, branch: "br_of_nobody" }), "NOT_FOUND");
  const own = await w.app.financeIntelligence(admin, Q);
  const booked = own.metrics.find((x) => x.id === "revenue.booked")!.value;
  const r: any = await w.app.fiCommandCenter(admin, { ...Q, locale: "ar" });
  assert.equal(r.dir, "rtl");
  assert.equal(metric(r, "FI.REV.NET").valueMinor, booked);
  assert.equal(metric(r, "FI.AR.OUTSTANDING").valueMinor, own.metrics.find((x) => x.id === "receivables.patient")!.value);
  assert.equal(metric(r, "FI.COST.DIRECT").valueMinor, null, "no stock recorded is not zero cost");
  assert.equal(metric(r, "FI.PROFIT.NET").valueMinor, null);
  const other: any = await w.app.fiCommandCenter(who.admin(O.orgId), Q);
  assert.ok(other.sections.howIsBusiness.every((m: any) => !m.valueMinor), "another organisation sees nothing");
});

test("one action per finding even in parallel, then investigate to assign with maker-checker, versions and permissions", async () => {
  const maker = who.admin(S.orgId), checker = { ...maker, userId: "second-admin" };
  // an examination that was performed and has no charge at all
  await w.db.system((c) => c.query("delete from charge_items where org_id=$1", [S.orgId]));
  const rs = await Promise.all([1, 2, 3].map(() => w.app.fiRefresh(maker, Q)));
  assert.equal(rs.reduce((n, r) => n + r.created, 0), rs[0]!.findings, "each finding filed once");
  const items = (await w.app.fiActions(maker)).items;
  assert.equal(items.length, rs[0]!.findings); assert.ok(items.length >= 1);
  assert.equal((await w.app.fiActions(who.admin(O.orgId))).items.length, 0);
  let a: any = items[0];
  const run = (p: typeof maker, command: object, version = a.version) => w.app.fiActionCommand(p, a.id, { command: command as never, expectedVersion: version });
  await rejectsCode(run(who.admin(O.orgId), { type: "investigate" }), "NOT_FOUND");
  await rejectsCode(run(who.reception(S.orgId), { type: "investigate" }), "FORBIDDEN");
  a = await run(maker, { type: "investigate" });
  await rejectsCode(run(maker, { type: "analyze", facts: ["f"], causes: [] }, 1), "VERSION_CONFLICT");
  a = await run(maker, { type: "analyze", facts: ["performed without a charge"], causes: [] });
  a = await run(maker, { type: "recommend", recommendation: "charge the examination" });
  await rejectsCode(run(maker, { type: "approve" }), "FOUR_EYES_REQUIRED");
  await rejectsCode(run({ ...checker, permissions: ["radiology.finance.view"] }, { type: "approve" }), "FORBIDDEN");
  a = await run(checker, { type: "approve" });
  await rejectsCode(run(maker, { type: "assign", assigneeId: "somebody-else" }), "INVALID_INPUT");
  a = await run(maker, { type: "assign", assigneeId: maker.userId });
  assert.equal((await w.app.fiActionEvents(maker, a.id)).events.length, 6);
  a = await run(maker, { type: "start" });
  await rejectsCode(run(maker, { type: "complete", evidence: [{ sourceType: "exam", sourceId: "typed-by-hand" }] }), "EVIDENCE_NOT_FOUND");
  a = await run(maker, { type: "complete", evidence: a.evidence.filter((e: any) => e.sourceType === "exam") });
  await assert.rejects(w.db.system((c) => c.query("update fi_action_event set actor_id='x'")), /append-only/);
  assert.equal((await w.app.fiDailyTick()).organisations, 2);
  assert.equal((await w.app.fiActions(maker)).items.length, items.length);
  // row level security holds even without a where clause
  assert.equal((await w.db.tenant(O.orgId, (c) => c.query("select count(*)::int n from fi_action"))).rows[0].n, 0);
});
