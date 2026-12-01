import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { giveConsent, buildSite, createWorld, iso, ok, outbox, who } from "./helpers.ts";
import type { Site, World } from "./helpers.ts";

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { kiorex: "CONNECTED", label: "http" }); });
after(async () => { await w.close(); });
const dr = () => who.dentist(S.orgId);

test("odontogram: start, chart, sign (sealed), amend to a new version, compare two versions", async () => {
  const e1 = ok(await w.call(dr(), "POST", "/v1/exams", { examId: "ex1", patientRef: S.patient, dentition: "PERMANENT" }));
  assert.equal(e1.version, 1); assert.equal(e1.status, "DRAFT");
  ok(await w.call(dr(), "PUT", "/v1/exams/ex1/teeth/16", { findings: [{ condition: "CARIES", surfaces: ["O"] }] }));
  ok(await w.call(dr(), "PUT", "/v1/exams/ex1/teeth/26", { findings: [{ condition: "MISSING" }] }));
  const bad = await w.call(dr(), "PUT", "/v1/exams/ex1/teeth/11", { findings: [{ condition: "CARIES", surfaces: ["Z"] }] });
  assert.equal(bad.status, 422); assert.equal(bad.body.code, "CHART_INVALID");
  const signed = ok(await w.call(dr(), "POST", "/v1/exams/ex1/sign", {}));
  assert.equal(signed.status, "SIGNED"); assert.match(signed.sealSha256, /^[0-9a-f]{64}$/); assert.equal(signed.signedBy, "dr-1");
  const v2 = ok(await w.call(dr(), "POST", "/v1/exams/ex1/amend", { reason: "caries restored after review" }));
  assert.equal(v2.version, 2); assert.equal(v2.supersedesVersion, 1); assert.equal(v2.status, "DRAFT");
  ok(await w.call(dr(), "PUT", `/v1/exams/${v2.id}/teeth/16`, { findings: [{ condition: "RESTORATION", surfaces: ["O"], material: "COMPOSITE" }] }));
  ok(await w.call(dr(), "POST", `/v1/exams/${v2.id}/sign`, {}));
  const cmp = ok(await w.call(dr(), "GET", `/v1/exams/ex1/compare/${v2.id}`));
  assert.deepEqual(cmp.changedTeeth, [16]); assert.equal(cmp.resolvedCariesSurfaces, 1); assert.equal(cmp.fromVersion, 1); assert.equal(cmp.toVersion, 2);
  assert.equal(ok(await w.call(dr(), "GET", `/v1/patients/${S.patient}/exams`)).exams.length, 2);
  const events = (await outbox(w, S.orgId)).filter((e) => e.event.name === "DentalExamSigned");
  assert.equal(events.length, 2);
});

test("periodontal chart: record six sites, sign, summary from configured thresholds, compare with the next exam", async () => {
  ok(await w.call(dr(), "POST", "/v1/perio", { perioId: "pe1", patientRef: S.patient }));
  const site = (pd: number, bop = false) => ({ pdMm: pd, recessionMm: 0, bop });
  ok(await w.call(dr(), "PUT", "/v1/perio/pe1/teeth/16", { measures: { sites: { DB: site(3), B: site(5, true), MB: site(4), DL: site(3), L: site(3), ML: site(6, true) }, mobility: 1 } }));
  const bad = await w.call(dr(), "PUT", "/v1/perio/pe1/teeth/11", { measures: { sites: { B: { pdMm: 40, recessionMm: 0, bop: false } } } });
  assert.equal(bad.status, 422); assert.equal(bad.body.code, "PERIO_INVALID");
  ok(await w.call(dr(), "POST", "/v1/perio/pe1/sign", {}));
  const sum = ok(await w.call(dr(), "GET", "/v1/perio/pe1/summary"));
  assert.equal(sum.sitesMeasured, 6); assert.equal(sum.sitesAtOrAbovePocket, 3); assert.equal(sum.sitesAtOrAboveDeep, 1); assert.equal(sum.bopPercent, 33.3); assert.equal(sum.teethWithMobility, 1);
  const p2 = ok(await w.call(dr(), "POST", "/v1/perio", { perioId: "pe2", patientRef: S.patient }));
  assert.equal(p2.version, 2); assert.equal(p2.chartId, "pe1");
  ok(await w.call(dr(), "PUT", "/v1/perio/pe2/teeth/16", { measures: { sites: { ML: site(3) } } }));
  ok(await w.call(dr(), "POST", "/v1/perio/pe2/sign", {}));
  const cmp = ok(await w.call(dr(), "GET", "/v1/perio/pe1/compare/pe2"));
  assert.equal(cmp.improved.length, 1); assert.equal(cmp.improved[0].site, "16ML");
});

test("treatment plan: accept with consent, complete clinical work with payment UNBILLED and insurance DENIED, estimate reports missing prices", async () => {
  const items = [
    { id: "i1", procedureCode: "KD-EXAM", phase: 1 },
    { id: "i2", procedureCode: "KD-FILL-COMP", phase: 2, tooth: 16, surfaces: ["O"], dependsOn: ["i1"] },
    { id: "i3", procedureCode: "KD-EXTRACT", phase: 3, tooth: 38, dependsOn: ["i1"] },
  ];
  const d = ok(await w.call(dr(), "POST", "/v1/plans", { planId: "plan1", patientRef: S.patient, items }));
  assert.equal(d.plan.clinical.state, "DRAFT");
  // not accepted yet: clinical work is refused
  assert.equal((await w.call(dr(), "POST", "/v1/plans/plan1/items/i1/session", {})).body.code, "CANNOT_START");
  ok(await w.call(dr(), "POST", "/v1/plans/plan1/present", {}));
  await giveConsent(w, S.orgId, S.patient, "consent-1");
  const acc = ok(await w.call(dr(), "POST", "/v1/plans/plan1/accept", { by: "PATIENT", consentRef: "consent-1" }));
  assert.equal(acc.plan.clinical.state, "ACCEPTED"); assert.match(acc.plan.acceptedDigest, /^[0-9a-f]{64}$/);
  // payment never started and insurance denied: clinical work still completes
  for (const e of ["require_preauth", "submit", "deny"]) ok(await w.call(dr(), "POST", "/v1/plans/plan1/items/i2/insurance", { event: e }));
  ok(await w.call(dr(), "POST", "/v1/plans/plan1/items/i1/session", {}));
  const s2 = ok(await w.call(dr(), "POST", "/v1/plans/plan1/items/i2/session", {}));
  assert.equal(s2.plan.items.find((i: any) => i.id === "i2").insurance.state, "DENIED"); assert.equal(s2.plan.items.find((i: any) => i.id === "i2").payment.state, "UNBILLED");
  // extraction needs its own consent and a recent image
  const blocked = await w.call(dr(), "POST", "/v1/plans/plan1/items/i3/session", {});
  assert.match(blocked.body.message, /ITEM_CONSENT_REQUIRED/); assert.match(blocked.body.message, /IMAGING_REQUIRED/);
  await giveConsent(w, S.orgId, S.patient, "consent-extract-38");
  ok(await w.call(dr(), "POST", "/v1/plans/plan1/items/i3/consent", { consentRef: "consent-extract-38" }));
  ok(await w.call(dr(), "POST", "/v1/imaging-studies", { patientRef: S.patient, studyInstanceUid: "1.2.840.1", modality: "PANORAMIC", takenAt: "2027-01-20T09:00:00.000Z", teeth: [] }));
  const done = ok(await w.call(dr(), "POST", "/v1/plans/plan1/items/i3/session", {}));
  assert.equal(done.plan.clinical.state, "COMPLETED"); assert.equal(done.plan.items.every((i: any) => i.status === "DONE"), true);
  const st = ok(await w.call(dr(), "GET", "/v1/plans/plan1/status"));
  assert.equal(st.progress.percent, 100); assert.equal(st.payment.UNBILLED, 3); assert.equal(st.insurance.DENIED, 1);
  // estimate: the test supplies its own price list; KD-EXTRACT has no price and is reported, not assumed
  const est = ok(await w.call(dr(), "POST", "/v1/plans/plan1/estimate", { prices: { currency: "EGP", pricesMinor: { "KD-EXAM": 10000, "KD-FILL-COMP": 25000 } } }));
  assert.equal(est.totalMinor, 35000); assert.equal(est.complete, false); assert.deepEqual(est.missingPrices, ["KD-EXTRACT"]);
  const none = ok(await w.call(dr(), "POST", "/v1/plans/plan1/estimate", {}));
  assert.equal(none.totalMinor, 0); assert.equal(none.missingPrices.length, 3);
  const ev = (await outbox(w, S.orgId)).map((e) => e.event.name);
  assert.ok(ev.includes("DentalTreatmentPlanAccepted")); assert.equal(ev.filter((n) => n === "DentalTreatmentItemCompleted").length, 3);
});

test("a minor's plan is accepted only by a guardian; minor status comes from the registered date of birth", async () => {
  ok(await w.call(dr(), "POST", "/v1/plans", { planId: "kidplan", patientRef: S.minor, items: [{ id: "k1", procedureCode: "KD-FLUOR", phase: 1 }] }));
  ok(await w.call(dr(), "POST", "/v1/plans/kidplan/present", {}));
  await giveConsent(w, S.orgId, S.minor, "c-kid", { guardian: true });
  const self = await w.call(dr(), "POST", "/v1/plans/kidplan/accept", { by: "PATIENT", consentRef: "c-kid" });
  assert.equal(self.body.code, "GUARDIAN_REQUIRED");
  const g = ok(await w.call(dr(), "POST", "/v1/plans/kidplan/accept", { by: "GUARDIAN", guardianRef: "guardian-9", consentRef: "c-kid" }));
  assert.equal(g.plan.acceptance.by, "GUARDIAN");
});

test("lab work order: disinfection before sending, full lifecycle with a remake", async () => {
  const lab = who.assistant(S.orgId);
  const wo = ok(await w.call(lab, "POST", "/v1/work-orders", { workOrderId: "wo1", patientRef: S.patient, vendor: { kind: "EXTERNAL", vendorId: "lab-9" }, impression: { kind: "PHYSICAL" }, dueAt: iso("09", "00", "2027-02-20"), items: [{ type: "CROWN", teeth: [16], material: "ZIRCONIA", shade: "A2" }] }));
  assert.equal(wo.workOrder.lifecycle.state, "DRAFT");
  assert.equal((await w.call(lab, "POST", "/v1/work-orders/wo1/events/send", {})).body.code, "DISINFECTION_REQUIRED");
  ok(await w.call(lab, "POST", "/v1/work-orders/wo1/disinfect", { agent: "agent-x" }));
  for (const e of ["send", "vendor_accept", "start_production", "ship", "receive"]) ok(await w.call(lab, "POST", `/v1/work-orders/wo1/events/${e}`, {}));
  assert.equal((await w.call(lab, "POST", "/v1/work-orders/wo1/events/request_remake", {})).body.code, "REASON_REQUIRED");
  ok(await w.call(lab, "POST", "/v1/work-orders/wo1/events/request_remake", { note: "margin open" }));
  for (const e of ["start_production", "ship", "receive", "complete"]) ok(await w.call(lab, "POST", `/v1/work-orders/wo1/events/${e}`, {}));
  const ov = ok(await w.call(lab, "GET", "/v1/work-orders/wo1/overview"));
  assert.equal(ov.state, "COMPLETED"); assert.equal(ov.remakes, 1); assert.equal(ov.overdue, false);
  assert.equal(ok(await w.call(lab, "GET", "/v1/work-orders")).workOrders.length, 1);
  const states = (await outbox(w, S.orgId)).filter((e) => e.event.name === "DentalWorkOrderStateChanged").map((e) => e.event.payload.state);
  assert.equal(states.length, 10); assert.equal(states.at(-1), "COMPLETED");
});

test("sterilization: release by policy, pack use linked to a visit, BI failure recall lists the exposed visit", async () => {
  const a = who.assistant(S.orgId);
  const cyc = (n: number, bi: string, extra: object = {}) => ({ cycleId: `cy${n}`, sterilizerId: "ac1", cycleNumber: n, program: "P134", measured: { temperatureC: 135, holdMinutes: 5 }, chemicalIndicator: "PASS", biologicalIndicator: bi, ...extra });
  assert.equal(ok(await w.call(a, "POST", "/v1/sterilizer-cycles", cyc(1, "PASS"))).decision, "RELEASED");
  assert.equal(ok(await w.call(a, "POST", "/v1/sterilizer-cycles", cyc(2, "PENDING"))).decision, "RELEASED"); // this organisation's policy does not hold for BI
  assert.equal(ok(await w.call(a, "POST", "/v1/sterilizer-cycles", cyc(3, "PENDING", { measured: { temperatureC: 120, holdMinutes: 5 } }))).decision, "FAILED");
  ok(await w.call(a, "POST", "/v1/packs", { packId: "pk1", cycleId: "cy1", label: "extraction set" }));
  ok(await w.call(a, "POST", "/v1/packs", { packId: "pk2", cycleId: "cy2", label: "restorative set" }));
  ok(await w.call(a, "POST", "/v1/packs", { packId: "pk3", cycleId: "cy2", label: "spare set" }));
  assert.equal((await w.call(a, "POST", "/v1/packs/pk3/use", { visitRef: "visit-0", patientRef: S.patient })).status, 200);
  const used = ok(await w.call(a, "POST", "/v1/packs/pk2/use", { visitRef: "visit-1", patientRef: S.patient }));
  assert.equal(used.pack.usedFor.visitRef, "visit-1");
  assert.equal((await w.call(a, "POST", "/v1/packs/pk2/use", { visitRef: "visit-2", patientRef: S.patient })).body.code, "PACK_ALREADY_USED");
  // the biological indicator of cycle 2 fails: recall
  const failed = ok(await w.call(a, "POST", "/v1/sterilizer-cycles/cy2/bi-result", { result: "FAIL" }));
  assert.equal(failed.decision, "FAILED"); assert.equal(failed.recalled, true);
  const recall = ok(await w.call(a, "GET", "/v1/sterilizer-cycles/cy2/recall"));
  assert.deepEqual(recall.affectedCycles, ["cy2"]); assert.deepEqual(recall.exposedVisits.map((v: any) => v.visitRef).sort(), ["visit-0", "visit-1"]);
  const ev = (await outbox(w, S.orgId)).find((e) => e.event.name === "DentalSterilizationRecallRaised")!;
  assert.equal(ev.event.payload.exposedVisitCount, 2); assert.deepEqual(ev.event.payload.affectedCycles, ["cy2"]);
  assert.equal(ok(await w.call(a, "GET", "/v1/packs/pk1")).pack.cycleId, "cy1"); // the earlier passing cycle is not part of the recall
  assert.equal((await w.call(a, "POST", "/v1/packs/pk1/use", { visitRef: "visit-3", patientRef: S.patient })).status, 200);
  assert.equal((await w.call(a, "POST", "/v1/sterilizer-cycles/cy2/bi-result", { result: "PASS" })).body.code, "BI_ALREADY_RECORDED");
});

test("imaging: radiology referral through the port, in-clinic request on a device, linked study visible to the chart", async () => {
  const r = ok(await w.call(dr(), "POST", "/v1/imaging-requests", { requestId: "im1", patientRef: S.patient, modality: "PANORAMIC", teeth: [], justification: "pre-implant planning", route: "RADIOLOGY_REFERRAL", pregnancy: "NOT_APPLICABLE" }));
  assert.equal(r.state, "REFERRED"); assert.equal(r.referralRef, "ref-im1");
  assert.deepEqual(w.imaging.calls.map((c) => [c.modalityCode, c.bodyPart]), [["PX", "JAW"]]);
  // in clinic: needs a usable device (licence recorded)
  ok(await w.call(who.admin(S.orgId), "POST", "/v1/equipment", { equipmentId: "xr1", branchId: "b1", kind: "XRAY_INTRAORAL", serial: "SN-1", radiationLicenceRef: "LIC-1" }));
  ok(await w.call(who.admin(S.orgId), "POST", "/v1/equipment", { equipmentId: "xr2", branchId: "b1", kind: "XRAY_INTRAORAL", serial: "SN-2" }));
  const noLic = await w.call(dr(), "POST", "/v1/imaging-requests", { requestId: "im2", patientRef: S.patient, modality: "PERIAPICAL", teeth: [16], justification: "pain on percussion", route: "IN_CLINIC", deviceId: "xr2" });
  assert.equal(noLic.body.code, "IMAGING_INVALID"); assert.match(noLic.body.message, /RADIATION_LICENCE_NOT_RECORDED/);
  assert.equal(ok(await w.call(dr(), "POST", "/v1/imaging-requests", { requestId: "im3", patientRef: S.patient, modality: "PERIAPICAL", teeth: [16], justification: "pain on percussion", route: "IN_CLINIC", deviceId: "xr1" })).state, "REQUESTED");
  ok(await w.call(dr(), "POST", "/v1/imaging-studies", { patientRef: S.patient, studyInstanceUid: "1.2.840.77", modality: "BITEWING", takenAt: "2027-02-01T10:00:00.000Z", teeth: [16, 26] }));
  const av = ok(await w.call(dr(), "GET", `/v1/patients/${S.patient}/imaging-availability?tooth=16`));
  assert.ok(av.modalities.includes("BITEWING"));
  assert.equal(ok(await w.call(dr(), "GET", "/v1/imaging-requests/im1")).state, "REFERRED");
});

test("chairs: booking with turnover, a conflict is refused, audit chain stays valid", async () => {
  const a = who.assistant(S.orgId);
  ok(await w.call(a, "POST", "/v1/chair-bookings", { appointmentRef: "ap1", chairId: S.chair, start: iso("09"), end: iso("09", "30") }));
  assert.equal((await w.call(a, "POST", "/v1/chair-bookings", { appointmentRef: "ap2", chairId: S.chair, start: iso("09", "40"), end: iso("10") })).body.code, "SLOT_UNAVAILABLE"); // inside the 15 minute turnover
  ok(await w.call(a, "POST", "/v1/chair-bookings", { appointmentRef: "ap3", chairId: S.chair, start: iso("09", "45"), end: iso("10", "15") }));
  const audit = ok(await w.call(who.admin(S.orgId), "GET", "/v1/audit"));
  assert.equal(audit.chainValid, true); assert.ok(audit.entries.length > 20);
});

test("marketplace listing plan: no duplicate listing for a dentist already listed", async () => {
  const plan = ok(await w.call(who.admin(S.orgId), "POST", "/v1/marketplace/listing-plan", {
    existing: [{ listingId: "L1", practitionerKey: "p1", clinicId: "c1", specialty: "DENTISTRY", serviceTypes: ["dental_consultation"] }],
    providers: [{ practitionerKey: "p1", clinicId: "c1", verified: true, services: ["dental_consultation", "dental_cleaning"] }, { practitionerKey: "p2", clinicId: "c1", verified: true, services: ["dental_emergency"] }, { practitionerKey: "p3", clinicId: "c1", verified: false, services: ["dental_cleaning"] }],
  }));
  assert.deepEqual(plan.ops.map((o: any) => o.op), ["ATTACH_SERVICES", "CREATE_LISTING", "SKIP"]);
  assert.deepEqual(plan.ops[0].serviceTypes, ["dental_cleaning"]);
});
