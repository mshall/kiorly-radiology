// R02 structured reporting: a coded assessment (here Lung-RADS on CT) is checked against the modality and sealed with the report text; on signing, the
// centre's OWN approved rule for that category creates a follow-up (none without a rule: Kiorly ships no clinical content); follow-ups are worked and closed.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, draftFlow, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "sr2" }); });
after(async () => { await w.close(); });
const text = { language: "en" as const, technique: "Low-dose CT chest (synthetic)", findings: "Synthetic solid nodule", impression: "Synthetic impression" };

test("the coded assessment is checked against the scheme and modality; no centre rule = no follow-up", async () => {
  const f = await draftFlow(w, S, "08");
  await rejectsCode(w.app.saveReportDraft(f.rad, f.reportId, { ...text, structured: { scheme: "BIRADS", category: "4A" } }), "STRUCTURED_MODALITY_MISMATCH");
  await rejectsCode(w.app.saveReportDraft(f.rad, f.reportId, { ...text, structured: { scheme: "LUNGRADS", category: "9" } }), "INVALID_INPUT");
  await rejectsCode(w.app.saveReportDraft(f.rad, f.reportId, { ...text, structured: { scheme: "LUNGRADS", category: "2", laterality: "LEFT" } } as never), "INVALID_INPUT");
  await w.app.saveReportDraft(f.rad, f.reportId, { ...text, structured: { scheme: "LUNGRADS", category: "3" } });
  await w.app.signReport(f.rad, f.reportId);
  assert.equal((await w.app.listFollowups(who.reception(S.orgId))).followups.filter((x: any) => x.reportId === f.reportId).length, 0);
});

test("with the centre's approved rule: signing creates the follow-up with its due date; the code is sealed; closing needs an outcome and a reason", async () => {
  await rejectsCode(w.app.setConfig(who.admin(S.orgId), "structured_followup", [{ scheme: "LUNGRADS", category: "3", action: "SHORT_INTERVAL_FOLLOW_UP", approvedBy: "rad-lead", approvedAt: w.now() }], "no interval"), "INVALID_CONFIG");
  await rejectsCode(w.app.setConfig(who.admin(S.orgId), "structured_followup", [{ scheme: "LUNGRADS", category: "3", action: "SHORT_INTERVAL_FOLLOW_UP", intervalMonths: 6, approvedBy: "", approvedAt: w.now() }], "no approver"), "INVALID_CONFIG");
  await w.app.setConfig(who.admin(S.orgId), "structured_followup", [{ scheme: "LUNGRADS", category: "3", action: "SHORT_INTERVAL_FOLLOW_UP", intervalMonths: 6, modality: "CT", approvedBy: "rad-lead", approvedAt: w.now() }, { scheme: "LUNGRADS", category: "1", action: "NONE", approvedBy: "rad-lead", approvedAt: w.now() }], "centre rules approved (E-10)");
  const f = await draftFlow(w, S, "09");
  await w.app.saveReportDraft(f.rad, f.reportId, { ...text, structured: { scheme: "LUNGRADS", category: "3", lesionCount: 1 } });
  const signed = await w.app.signReport(f.rad, f.reportId);
  const v = (await w.db.system((c) => c.query("select data from report_versions where report_id=$1 order by version_no desc limit 1", [f.reportId]))).rows[0].data;
  assert.deepEqual(v.content.structured, { scheme: "LUNGRADS", category: "3", lesionCount: 1 }); assert.equal(signed.contentHash, v.seal.contentHash);
  const fu = (await w.app.listFollowups(who.reception(S.orgId), { status: "OPEN" })).followups.find((x: any) => x.reportId === f.reportId)!;
  assert.equal(fu.action, "SHORT_INTERVAL_FOLLOW_UP"); assert.equal(fu.ruleApprovedBy, "rad-lead");
  const due = new Date(w.now()); due.setUTCMonth(due.getUTCMonth() + 6); assert.equal(fu.dueOn, due.toISOString().slice(0, 10));
  await rejectsCode(w.app.closeFollowup(who.reception(S.orgId), fu.id, { outcome: "DECLINED" }), "REASON_REQUIRED");
  assert.equal((await w.app.closeFollowup(who.reception(S.orgId), fu.id, { outcome: "BOOKED" })).status, "BOOKED");
  assert.equal((await w.app.closeFollowup(who.reception(S.orgId), fu.id, { outcome: "DONE" })).status, "DONE");
  await rejectsCode(w.app.closeFollowup(who.reception(S.orgId), fu.id, { outcome: "DONE" }), "INVALID_TRANSITION");
});

test("switched off for the organisation: no coded assessment is accepted (the text report works as before)", async () => {
  await w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: ["radiology.enabled", "radiology.marketplace"], gateEvidence: { "radiology.enabled": "TEST-GATE-1", "radiology.marketplace": "TEST-GATE-2" }, disabled: ["radiology.structured_reporting"] }, "off");
  const f = await draftFlow(w, S, "10");
  await rejectsCode(w.app.saveReportDraft(f.rad, f.reportId, { ...text, structured: { scheme: "LUNGRADS", category: "2" } }), "FEATURE_DISABLED");
  await w.app.saveReportDraft(f.rad, f.reportId, text); assert.equal((await w.app.signReport(f.rad, f.reportId)).state, "SIGNED");
});
