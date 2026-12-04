// R01 prior studies: earlier exams of the same patient at this centre, ranked (same procedure, same modality), newest first within a rank, with the
// signed impression for comparison; never a later exam, never another patient, never another centre.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, fullFlow, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site; let T: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "pr" }); T = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "pr2" }); });
after(async () => { await w.close(); });

test("priors: earlier signed CT of the same patient comes first with its impression; later exams and other centres never appear", async () => {
  const first = await fullFlow(w, S, { hh: "08" });
  const second = await fullFlow(w, S, { hh: "09" });
  await fullFlow(w, T, { hh: "08" });
  const r = await w.app.examPriors(who.radiologist(S.orgId), second.examId);
  assert.deepEqual(r.priors.map((x: any) => x.examId), [first.examId]);
  const pr = r.priors[0] as any; assert.equal(pr.relevance, "SAME_PROCEDURE"); assert.ok(pr.reportId); assert.ok(["SIGNED", "RELEASED"].includes(pr.reportState)); assert.equal(typeof pr.impression, "string");
  assert.deepEqual((await w.app.examPriors(who.radiologist(S.orgId), first.examId)).priors, [], "nothing before the first exam");
  await assert.rejects(w.app.examPriors(who.radiologist(T.orgId), second.examId), (e: any) => e.code === "NOT_FOUND", "another centre cannot read it");
});
