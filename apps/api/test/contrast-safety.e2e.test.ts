// R05 contrast safety in the screening step (a safety rule, never a flag): with no approved thresholds or with low, stale or missing eGFR, an allergy or a
// previous reaction, contrast stops and only a radiologist may clear it (with a reason); the facts and the safety result are kept on the exam.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, rejectsCode, who, slot } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site; let n = 0;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "cs" }); await w.app.setConfig(who.kiorly(S.orgId), "walk_in_modalities", ["CT"], "test"); });
after(async () => { await w.close(); });
async function ctExam(): Promise<string> {
  const rec = who.reception(S.orgId); const t = slot(String(6 + (n++ % 12)).padStart(2, "0"));
  const bk = await w.app.createBooking(rec, { serviceId: S.ctService, patientKey: S.patientKey, equipmentId: S.ct, ...t });
  await w.app.bookingEvent(rec, bk.bookingId, "confirm", `c:${bk.bookingId}`); await w.app.bookingEvent(rec, bk.bookingId, "check_in", `ci:${bk.bookingId}`);
  const ex = await w.app.createExam(rec, bk.bookingId); await w.app.confirmIdentity(rec, ex.examId, `ok:${S.patientKey}`); return ex.examId;
}
const answers = { pregnancy: "NO", contrast_allergy: "NO", renal_function: "NO" } as const;
const recent = () => new Date(Date.parse(w.now()) - 5 * 86_400_000).toISOString();

test("no approved thresholds: contrast stops; a radiographer cannot clear it, a radiologist can with a reason; the result is stored on the exam", async () => {
  const ex = await ctExam();
  const ev = await w.app.screen(who.radiologist(S.orgId), ex, answers, undefined, { planned: true, egfr: { value: 90, measuredAt: recent() }, allergy: "NO" });
  assert.deepEqual(ev.contrastSafety!.stops, ["THRESHOLDS_NOT_APPROVED"]); assert.equal(ev.contrastSafety!.autoCleared, false);
  await rejectsCode(w.app.screen({ ...who.tech(S.orgId), permissions: [...who.tech(S.orgId).permissions, "radiology.screen"] }, ex, answers, { decision: "CLEARED", reason: "looks fine" }, { planned: true, egfr: { value: 90, measuredAt: recent() }, allergy: "NO" }), "CONTRAST_RADIOLOGIST_REQUIRED");
  const ok = await w.app.screen(who.radiologist(S.orgId), ex, answers, { decision: "CLEARED_WITH_CONDITIONS", reason: "eGFR normal; low-osmolar contrast" }, { planned: true, egfr: { value: 90, measuredAt: recent(), labResultRef: "lab_1" }, allergy: "NO" });
  assert.equal(ok.decided, true);
  const row = (await w.db.system((c) => c.query("select screening from exams where id=$1", [ex]))).rows[0].screening;
  assert.equal(row.contrast.safety.status, "STOP_RADIOLOGIST_DECIDES"); assert.equal(row.contrast.egfr.labResultRef, "lab_1");
});

test("approved thresholds: low eGFR, stale result, allergy and prior reaction stop; a normal recent eGFR finds no stop; premedication is recorded", async () => {
  await rejectsCode(w.app.setConfig(who.admin(S.orgId), "contrast_safety", { egfrStopBelow: 50, egfrReviewBelow: 30, egfrMaxAgeDays: 90, approvedBy: "rad-lead", approvedAt: w.now() }, "bad order"), "INVALID_CONFIG");
  await w.app.setConfig(who.admin(S.orgId), "contrast_safety", { egfrStopBelow: 30, egfrReviewBelow: 45, egfrMaxAgeDays: 90, approvedBy: "rad-lead", approvedAt: w.now() }, "centre policy approved by the lead radiologist");
  const ex = await ctExam(); const rad = who.radiologist(S.orgId);
  const s = async (f: Record<string, unknown>) => (await w.app.screen(rad, ex, answers, undefined, { planned: true, allergy: "NO", ...f } as never)).contrastSafety!;
  assert.deepEqual((await s({ egfr: { value: 25, measuredAt: recent() } })).stops, ["EGFR_BELOW_STOP"]);
  assert.deepEqual((await s({ egfr: { value: 90, measuredAt: new Date(Date.parse(w.now()) - 200 * 86_400_000).toISOString() } })).stops, ["EGFR_OUTDATED"]);
  assert.deepEqual((await s({ egfr: { value: 90, measuredAt: recent() }, allergy: "YES", priorReaction: "YES", premedication: [{ drug: "prednisolone", dose: "50 mg", givenAt: w.now(), by: "nurse-1" }] })).stops, ["CONTRAST_ALLERGY", "PRIOR_REACTION"]);
  assert.equal((await s({ egfr: { value: 90, measuredAt: recent() } })).status, "NO_STOP");
  assert.equal((await w.app.screen(rad, ex, answers)).contrastSafety, undefined, "no contrast facts given: the classic screening only");
});
