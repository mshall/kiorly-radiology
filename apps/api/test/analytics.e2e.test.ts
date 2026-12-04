// S09 management analytics and R10 turnaround: KVF KPI definitions over this centre's bookings (numerator and denominator on every KPI, no data instead
// of 0% when there is no denominator), CSV export without formula injection, turnaround against the centre's targets, open exams past target, signatures per radiologist.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, draftFlow, fullFlow, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "an" }); });
after(async () => { await w.close(); });
const q = { from: "2027-01-01", to: "2027-01-31" };

test("KPIs by branch with denominators; utilisation is no data until the centre sets its opening minutes; CSV export", async () => {
  await fullFlow(w, S, { hh: "08" }); await fullFlow(w, S, { hh: "09" });
  const adm = who.admin(S.orgId);
  const k = await w.app.analyticsKpis(adm, { ...q, by: "branchRef" });
  const util = k.kpis.find((x: any) => x.id === "utilisation" && x.group === S.branchId);
  assert.equal(k.capacityConfigured, false); assert.equal(util?.value ?? null, null, "no opening minutes: no data, not 0%");
  const canc = k.kpis.find((x: any) => x.id === "cancellation_rate" && x.group === S.branchId)!; assert.ok(canc.denominator >= 2);
  await rejectsCode(w.app.setConfig(adm, "capacity", { minutesPerEquipmentPerDay: 5 }, "too small"), "INVALID_CONFIG");
  await w.app.setConfig(adm, "capacity", { minutesPerEquipmentPerDay: 480 }, "opening hours 8 to 16");
  const k2 = await w.app.analyticsKpis(adm, { ...q, by: "resourceRef" });
  const u2 = k2.kpis.find((x: any) => x.id === "utilisation" && x.group === S.ct)!; assert.equal(u2.denominator, 480 * 31); assert.ok(u2.numerator >= 0);
  const csv = await w.app.analyticsCsv(adm, { ...q, by: "branchRef" }); assert.match(csv, /^kpi,group,numerator,denominator,value\r\n/); assert.ok(csv.includes("no_show_rate"));
  await rejectsCode(w.app.analyticsKpis(adm, { from: "2027-02-01", to: "2027-01-01" }), "DATE_INVALID");
  await rejectsCode(w.app.analyticsKpis(who.reception(S.orgId), q), "FORBIDDEN");
});

test("turnaround against the centre's targets: signed exams measured, an unsigned exam past target is listed (accession only), signatures per radiologist", async () => {
  const adm = who.admin(S.orgId);
  await rejectsCode(w.app.setConfig(adm, "tat_targets", { ROUTINE: 1 }, "too short"), "INVALID_CONFIG");
  await w.app.setConfig(adm, "tat_targets", { ROUTINE: 60, URGENT: 30 }, "centre targets");
  const open = await draftFlow(w, S, "10"); w.clock.t += 3 * 3600_000;
  const t = await w.app.turnaround(adm, q);
  assert.equal(t.targetsConfigured, true);
  const ct = t.byModalityPriority.find((g: any) => g.modality === "CT" && g.priority === "ROUTINE")!; assert.ok(ct.signed >= 2); assert.equal(ct.targetMinutes, 60);
  const acc = (await w.db.system((c) => c.query("select accession from exams where id=$1", [open.examId]))).rows[0].accession;
  const late = t.openPastTarget.find((x: any) => x.accession === acc); assert.ok(late, "the unsigned exam is past target"); assert.ok(!("patientKey" in late));
  assert.ok(t.signaturesByRadiologist.some((r: any) => r.radiologist === "rad-1" && r.signed >= 2));
  await w.app.setConfig(adm, "flags", { enabled: ["radiology.enabled", "radiology.marketplace"], gateEvidence: { "radiology.enabled": "TEST-GATE-1", "radiology.marketplace": "TEST-GATE-2" }, disabled: ["radiology.analytics"] }, "off");
  await rejectsCode(w.app.turnaround(adm, q), "FEATURE_DISABLED");
});
