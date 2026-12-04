// R01 archive priors: the PACS's own studies for the patient (patient-level query) appear with the priors, minus the studies this centre already holds;
// an archive that is down never breaks the priors (the error is reported instead).
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, fullFlow, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site; let f: any;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "arp" }); f = await fullFlow(w, S, { hh: "09" }); });
after(async () => { await w?.close(); });

test("archive studies for the patient are listed, local ones are not repeated, another patient's never appear", async () => {
  w.pacs.addArchiveStudy({ studyInstanceUid: "1.2.840.77.1", accessionNumber: "OLD-2019-1", patientKey: S.patientKey, modality: "CT", seriesCount: 3, instanceCount: 120, studyDate: "2019-05-02", description: "CT chest (before go-live)" });
  w.pacs.addArchiveStudy({ studyInstanceUid: "1.2.840.77.2", accessionNumber: "OLD-2019-2", patientKey: "someone-else", modality: "MR", seriesCount: 1, instanceCount: 10, studyDate: "2019-06-01", description: null });
  const r = await w.app.examPriors(who.radiologist(S.orgId), f.examId);
  assert.equal(r.archive.supported, true);
  assert.deepEqual(r.archive.studies.map((s: any) => s.studyInstanceUid), ["1.2.840.77.1"], "the local study is not repeated; another patient's never appears");
  assert.equal((r.archive.studies[0] as any).description, "CT chest (before go-live)");
});

test("an archive that is down is reported, the priors still answer", async () => {
  w.pacs.failNext = true;
  const r = await w.app.examPriors(who.radiologist(S.orgId), f.examId);
  assert.equal(r.archive.error, "PACS_UNAVAILABLE"); assert.deepEqual(r.archive.studies, []); assert.ok(Array.isArray(r.priors));
});
