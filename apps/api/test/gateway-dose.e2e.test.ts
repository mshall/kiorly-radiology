// R03 end to end at the API: the edge gateway (its own identity) posts a parsed RDSR by accession; the values are recorded as RDSR for that exam and
// checked against the physicist's levels; staff cannot use the gateway route; an unknown accession is NOT_FOUND; the same report twice is DUPLICATE.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSyntheticDoseSr, parseDoseReport } from "@kiorly/radiology-adapters";
import { buildSite, createWorld, fullFlow, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site; let f: any; let accession = "";
before(async () => {
  w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "gwd" });
  f = await fullFlow(w, S, { hh: "09", until: "acquired" }); accession = (await w.db.system((c) => c.query("select accession from exams where id=$1", [f.examId]))).rows[0].accession;
  await w.app.setConfig(who.admin(S.orgId), "dose_reference_levels" as never, [{ modality: "CT", metric: "CTDIVOL", level: 50, setBy: "physicist-1", basis: "synthetic local survey" }], "levels");
});
after(async () => { await w?.close(); });

test("a parsed RDSR posted by the gateway is recorded against the exam and checked against the levels", async () => {
  const parsed = parseDoseReport(buildSyntheticDoseSr({ studyInstanceUid: "1.2.3", accessionNumber: accession, patientId: S.patientKey, patientName: "SYN", studyDateTime: "2027-01-11T09:00:00Z" }, { ct: { events: [{ ctdiVolMgy: 62, dlpMgyCm: 900 }], totalDlpMgyCm: 900 } }).bytes)!;
  const gw = { ...who.tech(S.orgId), userId: "edge-gw", permissions: ["radiology.gateway"] };
  await rejectsCode(w.app.recordGatewayDose(who.tech(S.orgId), { accessionNumber: accession, ...parsed.values }), "FORBIDDEN");
  await rejectsCode(w.app.recordGatewayDose(gw as never, { accessionNumber: "NOPE123", ...parsed.values }), "NOT_FOUND");
  const r = await w.app.recordGatewayDose(gw as never, { accessionNumber: parsed.accessionNumber, ...parsed.values });
  assert.deepEqual(r.alerts, [{ metric: "CTDIVOL", value: 62, level: 50 }]);
  const row = (await w.db.system((c) => c.query("select source, ctdivol_mgy, dlp_mgycm from dose_records where exam_id=$1", [f.examId]))).rows[0];
  assert.equal(row.source, "RDSR"); assert.equal(Number(row.dlp_mgycm), 900);
  await rejectsCode(w.app.recordGatewayDose(gw as never, { accessionNumber: accession, ...parsed.values }), "DUPLICATE");
});
