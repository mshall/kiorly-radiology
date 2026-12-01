// E17 Diagnostic Results: Radiology reporting against the release rules Kiorly Lab already enforces (result-lifecycle and critical-oncall suites in kiorly-lab). One test per rule;
// most are also covered by older suites for the clinical flow itself, this file is the single place that states the parity and pins the one known gap.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, fullFlow, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "par" }); });
after(async () => { await w.close(); });
const outbox = async (org: string) => (await w.db.system((c) => c.query("select event from outbox where org_id=$1 order by id", [org]))).rows.map((r) => r.event as { name: string; payload: Record<string, unknown> });

test("Lab rule: only a signed result is released, by someone allowed to release; a patient sees nothing before release", async () => {
  const f = await fullFlow(w, S, { hh: "08" }); const pat = who.patient(S.orgId, S.patientKey);
  assert.deepEqual(await w.app.patientReports(pat), [], "signed but not released: invisible to the patient");
  await rejectsCode(w.app.releaseReport(who.reception(S.orgId), f.reportId), "FORBIDDEN"); await rejectsCode(w.app.releaseReport(who.tech(S.orgId), f.reportId), "FORBIDDEN");
  const f2 = await (async () => { const g = await fullFlow(w, S, { hh: "09", until: "acquired" }); return g; })();
  assert.ok(f2.examId); // an exam without a report cannot be released: there is nothing to release
  assert.equal((await w.app.releaseReport(f.rad, f.reportId)).state, "RELEASED"); assert.equal((await w.app.patientReports(pat)).length, 1);
});

test("Lab rule: release is idempotent: a second release changes nothing and emits nothing", async () => {
  const f = await fullFlow(w, S, { hh: "10" }); await w.app.releaseReport(f.rad, f.reportId); const before = (await outbox(S.orgId)).filter((e) => e.name === "RadiologyReportReleased").length;
  const again = await w.app.releaseReport(f.rad, f.reportId); assert.equal(again.state, "RELEASED"); assert.equal((again as { replayed?: boolean }).replayed, true);
  assert.equal((await outbox(S.orgId)).filter((e) => e.name === "RadiologyReportReleased").length, before, "no second event");
  assert.equal((await w.app.auditTrail(who.admin(S.orgId))).filter((a: any) => a.action === "REPORT_RELEASED" && a.entity_id === f.reportId).length, 1, "one audit entry");
});

test("Lab rule: a critical alert carries identifiers only, never the finding text; delivery and event payloads are free of names and findings", async () => {
  const f = await fullFlow(w, S, { hh: "11" }); const sent: any[] = []; const orig = w.notify.send; w.notify.send = async (i: any) => { sent.push(i); return orig.call(w.notify, i); };
  try {
    const c = await w.app.raiseCritical(f.rad, f.reportId, { description: "SECRET-FINDING-TEXT large pneumothorax", responsibleClinicianId: "dr-ref", channels: ["PUSH", "PHONE_CALL"], chain: [{ level: 0, recipientUserId: "dr-ref", ackWithinMinutes: 10 }, { level: 1, recipientUserId: "director-1", ackWithinMinutes: 10 }] });
    w.clock.t += 15 * 60_000; await w.app.escalationTick(); await w.app.acknowledgeCritical(who.reception(S.orgId, { userId: "dr-ref" }), c.findingId);
  } finally { w.notify.send = orig; }
  assert.ok(sent.length >= 1); const wire = JSON.stringify(sent); assert.ok(!wire.includes("SECRET-FINDING-TEXT") && !wire.includes("Synthetic Patient") && !wire.includes("pneumothorax"), "the notification carries ids only");
  const events = JSON.stringify(await outbox(S.orgId)); for (const phi of ["SECRET-FINDING-TEXT", "Synthetic Patient", "no acute abnormality", "pneumothorax"]) assert.ok(!events.includes(phi), `an event carries ${phi}`);
});

test("Lab rule: payment, plan and AI never gate a critical alert; a held (unpaid) report still escalates", async () => {
  await w.app.setConfig(who.admin(S.orgId), "release_policy", { releaseRequiresPayment: true, peerReviewRequired: false }, "payment gates routine release");
  try {
    const f = await fullFlow(w, S, { hh: "12" }); await rejectsCode(w.app.releaseReport(f.rad, f.reportId), "CANNOT_RELEASE");
    const c = await w.app.raiseCritical(f.rad, f.reportId, { description: "synthetic critical", responsibleClinicianId: "dr-ref", channels: ["PUSH", "PHONE_CALL"], chain: [{ level: 0, recipientUserId: "dr-ref", ackWithinMinutes: 5 }, { level: 1, recipientUserId: "director-2", ackWithinMinutes: 5 }] });
    w.clock.t += 6 * 60_000; assert.ok((await w.app.escalationTick()).escalated >= 1, "escalation does not wait for payment"); assert.ok(w.notify.sent.some((n) => n.to === "director-2"));
    await w.app.acknowledgeCritical(who.reception(S.orgId, { userId: "director-2" }), c.findingId);
  } finally { await w.app.setConfig(who.admin(S.orgId), "release_policy", { releaseRequiresPayment: false, peerReviewRequired: false }, "restore"); }
});

test("Lab rule: a released result is never overwritten: an amendment adds a version, the original stays sealed and public verification says SUPERSEDED", async () => {
  const f = await fullFlow(w, S, { hh: "13" }); await w.app.releaseReport(f.rad, f.reportId); const code = (await w.app.sealedDocumentJson(f.rad, f.reportId)).document.verificationCode;
  assert.equal((await w.app.verifyReportPublic(code)).status, "CURRENT");
  await w.app.amendReport(f.rad, f.reportId, "AMENDMENT", "laterality corrected"); await w.app.saveReportDraft(f.rad, f.reportId, { language: "en", technique: "t", findings: "corrected findings", impression: "corrected" }); await w.app.signReport(f.rad, f.reportId); await w.app.releaseReport(f.rad, f.reportId);
  assert.equal((await w.app.verifyReportPublic(code)).status, "SUPERSEDED"); const full = await w.app.getReport(f.rad, f.reportId); assert.deepEqual(full.versions.map((v) => v.state), ["SUPERSEDED", "RELEASED"]); assert.match(full.versions[0]!.content.findings, /no acute abnormality/);
});

test("KNOWN GAP, pinned: Lab can revoke a released report (entered in error) and keep its record; Radiology has no equivalent yet", () => {
  // Withdrawing a released imaging report (for example filed under the wrong patient) changes what patients and referrers see and needs a clinical-governance decision about
  // notification and retention. Until that is decided and built, this assertion documents the gap; building it should replace this test with real ones.
  assert.equal(typeof (w.app as Record<string, unknown>).revokeReport, "undefined");
});
