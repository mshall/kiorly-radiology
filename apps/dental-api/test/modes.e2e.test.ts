import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { giveConsent, buildSite, createWorld, iso, ok, who } from "./helpers.ts";
import type { Site, World } from "./helpers.ts";

let w: World;
before(async () => { w = await createWorld(); });
after(async () => { await w.close(); });
const MODES = [
  ["INDEPENDENT_ORGANIZATION", "CONNECTED"], ["INDEPENDENT_ORGANIZATION", "DISCONNECTED"], ["INTEGRATED_DEPARTMENT", "CONNECTED"], ["INTEGRATED_DEPARTMENT", "DISCONNECTED"],
] as const;

/** Every internal workflow, end to end: it must behave identically in all four combinations. */
async function internalFeatures(s: Site, tag: string) {
  const dr = who.dentist(s.orgId), a = who.assistant(s.orgId);
  ok(await w.call(dr, "POST", "/v1/exams", { examId: `ex-${tag}`, patientRef: s.patient, dentition: "PERMANENT" }));
  ok(await w.call(dr, "PUT", `/v1/exams/ex-${tag}/teeth/36`, { findings: [{ condition: "CARIES", surfaces: ["O"] }] }));
  assert.equal(ok(await w.call(dr, "POST", `/v1/exams/ex-${tag}/sign`, {})).status, "SIGNED");
  ok(await w.call(dr, "POST", "/v1/plans", { planId: `pl-${tag}`, patientRef: s.patient, items: [{ id: "a", procedureCode: "KD-FILL-COMP", phase: 1, tooth: 36, surfaces: ["O"] }] }));
  ok(await w.call(dr, "POST", `/v1/plans/pl-${tag}/present`, {}));
  await giveConsent(w, s.orgId, s.patient, `c-${tag}`);
  ok(await w.call(dr, "POST", `/v1/plans/pl-${tag}/accept`, { by: "PATIENT", consentRef: `c-${tag}` }));
  assert.equal(ok(await w.call(dr, "POST", `/v1/plans/pl-${tag}/items/a/session`, {})).plan.clinical.state, "COMPLETED");
  assert.equal(ok(await w.call(a, "POST", "/v1/sterilizer-cycles", { cycleId: `cy-${tag}`, sterilizerId: "ac1", cycleNumber: 1, program: "P134", measured: { temperatureC: 135, holdMinutes: 5 }, chemicalIndicator: "PASS", biologicalIndicator: "PASS" })).decision, "RELEASED");
  ok(await w.call(a, "POST", "/v1/chair-bookings", { appointmentRef: `ap-${tag}`, chairId: s.chair, start: iso("09"), end: iso("09", "30") }));
  ok(await w.call(a, "POST", "/v1/work-orders", { workOrderId: `wo-${tag}`, patientRef: s.patient, vendor: { kind: "IN_HOUSE", vendorId: "in-house-lab" }, impression: { kind: "DIGITAL_SCAN", fileRef: "scan-1" }, items: [{ type: "NIGHT_GUARD", teeth: [], arch: "UPPER", material: "ACRYLIC" }] }));
  ok(await w.call(dr, "POST", "/v1/imaging-requests", { requestId: `im-${tag}`, patientRef: s.patient, modality: "PANORAMIC", teeth: [], justification: "routine baseline", route: "RADIOLOGY_REFERRAL" }));
}

for (const [structure, kiorex] of MODES) {
  test(`${structure} x ${kiorex}: every internal feature works; no hard Kiorex dependency`, async () => {
    const s = await buildSite(w, { structure, kiorex, label: `${structure.slice(0, 3)}${kiorex.slice(0, 3)}` });
    await internalFeatures(s, "m");
    const mode = ok(await w.call(who.dentist(s.orgId), "GET", "/v1/mode"));
    assert.equal(mode.mode.verticalAvailable, true); assert.equal(mode.mode.hardKiorexDependency, false);
    assert.equal(mode.mode.patientRegistry, structure === "INTEGRATED_DEPARTMENT" ? "HOST_ORGANIZATION_SHARED" : "OWN");
    assert.equal(mode.mode.marketplaceActive, kiorex === "CONNECTED");
    const listing = await w.call(who.admin(s.orgId), "POST", "/v1/marketplace/listing-plan", { providers: [{ practitionerKey: "p1", clinicId: "c1", verified: true, services: ["dental_cleaning"] }] });
    if (kiorex === "CONNECTED") assert.equal(ok(listing).ops[0].op, "CREATE_LISTING");
    else { assert.equal(listing.status, 409); assert.equal(listing.body.code, "MARKETPLACE_CLOSED"); assert.match(listing.body.message, /KIOREX_DISCONNECTED/); }
  });
}

test("Kiorex unreachable: new marketplace intake pauses, every internal feature keeps working", async () => {
  const s = await buildSite(w, { kiorex: "CONNECTED", label: "unreach" });
  w.reach.up = false;
  try {
    const r = await w.call(who.admin(s.orgId), "POST", "/v1/marketplace/listing-plan", { providers: [] });
    assert.equal(r.status, 409); assert.match(r.body.message, /KIOREX_UNREACHABLE/);
    await internalFeatures(s, "u");
  } finally { w.reach.up = true; }
  assert.equal((await w.call(who.admin(s.orgId), "POST", "/v1/marketplace/listing-plan", { providers: [] })).status, 200);
});

test("marketplace needs its own flag and the organisation switch; a sub-feature flag never disables internal work", async () => {
  const noFlag = await buildSite(w, { kiorex: "CONNECTED", flags: ["dental.enabled"], label: "nomf" });
  const r = await w.call(who.admin(noFlag.orgId), "POST", "/v1/marketplace/listing-plan", { providers: [] });
  assert.deepEqual([r.status, r.body.code, r.body.key], [403, "FEATURE_DISABLED", "dental.marketplace"]);
  const noSwitch = await buildSite(w, { kiorex: "CONNECTED", label: "nosw" });
  ok(await w.call(who.admin(noSwitch.orgId), "PUT", "/v1/marketplace/switch", { enabled: false }));
  const r2 = await w.call(who.admin(noSwitch.orgId), "POST", "/v1/marketplace/listing-plan", { providers: [] });
  assert.equal(r2.body.code, "MARKETPLACE_CLOSED"); assert.match(r2.body.message, /ORGANIZATION_SWITCH_OFF/);
  // lab, imaging and marketplace flags all off: charting, plans and sterilization still work
  const core = await buildSite(w, { flags: ["dental.enabled"], label: "core" });
  const dr = who.dentist(core.orgId);
  // lab work orders are an ordinary capability: on by default for an entitled organisation, and an admin can switch them off explicitly
  ok(await w.call(who.kiorly(core.orgId), "PUT", `/v1/admin/organizations/${core.orgId}/flags`, { flags: { "dental.lab_work_orders": false } }));
  ok(await w.call(dr, "POST", "/v1/exams", { examId: "e", patientRef: core.patient, dentition: "PERMANENT" }));
  assert.equal((await w.call(who.assistant(core.orgId), "POST", "/v1/work-orders", { workOrderId: "w", patientRef: core.patient, vendor: { kind: "IN_HOUSE", vendorId: "v" }, impression: { kind: "DIGITAL_SCAN", fileRef: "f" }, items: [{ type: "NIGHT_GUARD", teeth: [], arch: "UPPER", material: "ACRYLIC" }] })).body.key, "dental.lab_work_orders");
  assert.equal((await w.call(dr, "POST", "/v1/imaging-requests", { requestId: "i", patientRef: core.patient, modality: "PANORAMIC", justification: "baseline", route: "RADIOLOGY_REFERRAL" })).body.key, "dental.imaging");
  assert.equal((await w.call(who.assistant(core.orgId), "POST", "/v1/sterilizer-cycles", { cycleId: "c", sterilizerId: "s", cycleNumber: 1, program: "P134", measured: { temperatureC: 135, holdMinutes: 5 }, chemicalIndicator: "PASS", biologicalIndicator: "PASS" })).status, 200);
});

test("integrated department with no host organisation: writes refused, existing data stays readable", async () => {
  const s = await buildSite(w, { structure: "INTEGRATED_DEPARTMENT", hostVerticals: ["clinic"], label: "nohost" });
  const dr = who.dentist(s.orgId);
  ok(await w.call(dr, "POST", "/v1/exams", { examId: "pre", patientRef: s.patient, dentition: "PERMANENT" }));
  await w.db.system((c) => c.query("update organizations set host_verticals='{}' where id=$1", [s.orgId]));
  const r = await w.call(dr, "POST", "/v1/exams", { examId: "post", patientRef: s.patient, dentition: "PERMANENT" });
  assert.deepEqual([r.status, r.body.code, r.body.key, r.body.scope], [403, "FEATURE_DISABLED", "dental.enabled", "org"]);
  assert.deepEqual(r.body.reasons, ["NO_HOST_ORGANIZATION"]);
  assert.equal(ok(await w.call(dr, "GET", "/v1/exams/pre")).id, "pre");
});
