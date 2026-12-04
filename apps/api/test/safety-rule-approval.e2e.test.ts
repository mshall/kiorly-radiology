// E22 Clinical Safety: screening rules need a second, credentialed clinician's approval and are versioned; OFF by default (the configured list keeps working until the flag is on).
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { credentialFor, buildSite, createWorld, rejectsCode, who, slot } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site; let T: Site; let n = 0;
const RULE = { modalities: ["CT"], questionKey: "contrast_allergy", triggerAnswer: "YES", severity: "BLOCK_UNTIL_PHYSICIAN" };
const maker = (org: string) => ({ ...who.admin(org), userId: "maker-1", permissions: ["radiology.admin"] });
const checker = (org: string, o: Record<string, unknown> = {}) => ({ ...who.radiologist(org, { userId: "checker-1" }), permissions: ["radiology.safety.rule.approve", "radiology.screen", "radiology.view"], ...o }) as any;
const enable = (org: string) => w.app.setConfig(who.kiorly(org), "flags", { enabled: ["radiology.enabled", "radiology.marketplace", "radiology.safety.rule_approval"], gateEvidence: { "radiology.enabled": "G1", "radiology.marketplace": "G2", "radiology.safety.rule_approval": "G-clinical-signoff-test" } }, "enable rule approval for the test");
/** A CT exam ready for screening (walk-in), returning the exam id. */
async function ctExam(s: Site): Promise<string> {
  const rec = who.reception(s.orgId); const t = slot(String(6 + (n++ % 12)).padStart(2, "0"));
  const bk = await w.app.createBooking(rec, { serviceId: s.ctService, patientKey: s.patientKey, equipmentId: s.ct, ...t });
  await w.app.bookingEvent(rec, bk.bookingId, "confirm", `c:${bk.bookingId}`); await w.app.bookingEvent(rec, bk.bookingId, "check_in", `ci:${bk.bookingId}`);
  const ex = await w.app.createExam(rec, bk.bookingId); await w.app.confirmIdentity(rec, ex.examId, `ok:${s.patientKey}`); return ex.examId;
}
const screenOf = (s: Site, examId: string, answers: Record<string, "YES" | "NO" | "UNKNOWN">) => w.app.screen(who.radiologist(s.orgId), examId, answers);
before(async () => {
  w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "sr" }); T = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "srt" });
  await w.app.setConfig(who.kiorly(S.orgId), "walk_in_modalities", ["CT"], "test"); await w.app.setConfig(who.kiorly(T.orgId), "walk_in_modalities", ["CT"], "test");
});
after(async () => { await w.close(); });

test("OFF by default: drafting is refused and the configured list screens exactly as before", async () => {
  await rejectsCode(w.app.draftScreeningRule(maker(S.orgId), { ruleId: "ct-contrast", rule: RULE }), "FEATURE_DISABLED");
  await w.app.setConfig(who.admin(S.orgId), "screening_rules", [{ id: "cfg-1", modalities: ["CT"], questionKey: "contrast_allergy", triggerAnswer: "YES", severity: "BLOCK_UNTIL_PHYSICIAN", clinicallyReviewedBy: "typed-by-an-admin" }], "legacy configured rule");
  const ev = (await screenOf(S, await ctExam(S), { contrast_allergy: "YES" })).evaluation; assert.deepEqual(ev.flags.map((f: any) => f.ruleId), ["cfg-1"]);
  assert.equal((await w.app.listScreeningRules(maker(S.orgId))).policy, "CONFIGURATION");
});

test("ON: the configured list stops firing (the safe direction: coverage gaps and a physician), only approved versions fire", async () => {
  await enable(S.orgId); const ex = await ctExam(S);
  const ev = (await screenOf(S, ex, { contrast_allergy: "YES" })).evaluation; assert.deepEqual(ev.flags, []); assert.ok(ev.unreviewedCoverageGaps.includes("contrast_allergy")); assert.equal(ev.requiresPhysician, true);
  assert.equal((await w.app.listScreeningRules(maker(S.orgId))).policy, "APPROVED_VERSIONS_ONLY");
});

test("maker-checker: the author, a non-clinician, an unverified or expired clinician and a missing permission cannot approve; a second credentialed clinician can", async () => {
  const org = S.orgId; const d = await w.app.draftScreeningRule(maker(org), { ruleId: "ct-contrast", rule: RULE }); assert.deepEqual([d.version, d.state], [1, "DRAFT"]);
  const ref = { ruleId: "ct-contrast", version: 1 };
  await rejectsCode(w.app.approveScreeningRule(maker(org), ref), "FORBIDDEN");
  await rejectsCode(w.app.approveScreeningRule(checker(org, { clinicalRole: "RECEPTIONIST" }), ref), "NOT_A_CLINICIAN");
  await rejectsCode(w.app.approveScreeningRule(checker(org, { clinicalRole: "RADIOGRAPHER" }), ref), "NOT_A_CLINICIAN");
  // S12: decided by the credential register, not the token
  await rejectsCode(w.app.approveScreeningRule(checker(org, { userId: "no-register-entry", credentialStatus: "VERIFIED" }), ref), "CREDENTIAL_NOT_VERIFIED");
  await credentialFor(w, org, "lapsed-1", { expiresOn: "2026-01-01" });
  await rejectsCode(w.app.approveScreeningRule(checker(org, { userId: "lapsed-1" }), ref), "LICENCE_EXPIRED");
  await credentialFor(w, org, "unverified-1", { status: "UNVERIFIED" });
  await rejectsCode(w.app.approveScreeningRule(checker(org, { userId: "unverified-1" }), ref), "CREDENTIAL_NOT_VERIFIED");
  await credentialFor(w, org, "dr-both");
  const selfMade = await w.app.draftScreeningRule({ ...maker(org), userId: "dr-both", permissions: ["radiology.admin", "radiology.safety.rule.approve"] }, { ruleId: "ct-self", rule: RULE });
  await rejectsCode(w.app.approveScreeningRule(checker(org, { userId: "dr-both" }), { ruleId: "ct-self", version: selfMade.version }), "SELF_APPROVAL_FORBIDDEN");
  await assert.rejects(w.db.system((c) => c.query("update screening_rule_versions set state='APPROVED', approver=author, approver_role='RADIOLOGIST', decided_at=now() where rule_id='ct-self'")), (e: any) => e.code === "INVALID_INPUT", "the database refuses approver = author as well");
  assert.deepEqual(await w.app.approveScreeningRule(checker(org), ref), { ruleId: "ct-contrast", version: 1, state: "APPROVED" });
  await rejectsCode(w.app.approveScreeningRule(checker(org, { userId: "checker-2" }), ref), "INVALID_TRANSITION");
});

test("an approved version fires, with the approver as reviewer and the version recorded on the exam and in the audit trail; a newer approved version retires the old one", async () => {
  const org = S.orgId; const ex = await ctExam(S);
  const dec = await w.app.screen(who.radiologist(org), ex, { contrast_allergy: "YES", pregnancy: "NO", renal_function: "NO" }, { decision: "NOT_CLEARED", reason: "contrast allergy reported, physician to review" });
  assert.equal(dec.decided, true); assert.deepEqual(dec.evaluation.flags.map((f: any) => [f.ruleId, f.severity]), [["ct-contrast", "BLOCK_UNTIL_PHYSICIAN"]]);
  const stored = (await w.db.system((c) => c.query("select screening from exams where id=$1", [ex]))).rows[0].screening; assert.deepEqual(stored.ruleVersions, { "ct-contrast": 1 });
  assert.ok((await w.app.auditTrail(who.admin(org))).some((a: any) => a.action === "SCREENING_DECIDED" && a.entity_id === ex));
  const v2 = await w.app.draftScreeningRule(maker(org), { ruleId: "ct-contrast", rule: { ...RULE, severity: "REVIEW" } }); assert.equal(v2.version, 2);
  assert.equal((await screenOf(S, await ctExam(S), { contrast_allergy: "YES" })).evaluation.flags[0]!.severity, "BLOCK_UNTIL_PHYSICIAN", "v2 is a draft: v1 keeps firing");
  await w.app.approveScreeningRule(checker(org, { userId: "checker-3" }), { ruleId: "ct-contrast", version: 2 });
  assert.equal((await screenOf(S, await ctExam(S), { contrast_allergy: "YES" })).evaluation.flags[0]!.severity, "REVIEW");
  const list = (await w.app.listScreeningRules(maker(org))).versions; assert.deepEqual(list.filter((v: any) => v.rule_id === "ct-contrast").map((v: any) => v.state), ["RETIRED", "APPROVED"]);
});

test("reject needs a reason; retire needs a reason and takes the rule out of service; bad rule shapes are refused; another organisation is untouched", async () => {
  const org = S.orgId; await w.app.draftScreeningRule(maker(org), { ruleId: "mr-implant", rule: { modalities: ["MRI"], questionKey: "implant_mri_safety", triggerAnswer: "UNKNOWN_OR_YES", severity: "BLOCK_UNTIL_PHYSICIAN" } });
  await rejectsCode(w.app.rejectScreeningRule(checker(org), { ruleId: "mr-implant", version: 1 }), "REASON_REQUIRED");
  assert.equal((await w.app.rejectScreeningRule(checker(org), { ruleId: "mr-implant", version: 1, note: "wording unclear" })).state, "REJECTED");
  await rejectsCode(w.app.retireScreeningRule(checker(org), { ruleId: "ct-contrast", reason: "x" }), "REASON_REQUIRED");
  await w.app.retireScreeningRule(checker(org), { ruleId: "ct-contrast", reason: "superseded by a new protocol" });
  const ev = (await screenOf(S, await ctExam(S), { contrast_allergy: "YES" })).evaluation; assert.deepEqual(ev.flags, []); assert.equal(ev.requiresPhysician, true);
  for (const bad of [{ ...RULE, modalities: ["NOPE"] }, { ...RULE, triggerAnswer: "MAYBE" }, { ...RULE, severity: "LOW" }, { ...RULE, questionKey: "Bad Key" }, null]) await rejectsCode(w.app.draftScreeningRule(maker(org), { ruleId: "x1", rule: bad }), "INVALID_INPUT");
  await rejectsCode(w.app.draftScreeningRule(maker(org), { ruleId: "bad id!", rule: RULE }), "INVALID_INPUT");
  await enable(T.orgId); assert.deepEqual((await w.app.listScreeningRules(maker(T.orgId))).versions, []);
  await rejectsCode(w.app.listScreeningRules(who.reception(org)), "FORBIDDEN");
});
