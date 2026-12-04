// E20 terminology on engines Terminology: DICOM modality codes with AR/EN display; the centre's procedure codes; only reviewed mappings to a standard system
// count, so two differently coded examinations mapped EQUIVALENT to the same concept are the same procedure for prior studies; search by code or name.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { rankPriors } from "@kiorly/radiology-domain";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { centreTerminology, sameProcedureVia } from "../src/terminology.ts";

let w: World; let S: Site;
before(async () => {
  w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "trm" });
  await w.app.addService(who.admin(S.orgId), { id: `${S.orgId}_ct2`, departmentId: S.deptId, modality: "CT", code: "CT-BRAIN-PLAIN", nameEn: "CT brain without contrast", nameAr: "أشعة مقطعية للمخ بدون صبغة", priceMinor: 120000 } as never);
});
after(async () => { await w?.close(); });

test("only reviewed mappings count; two codes mapped EQUIVALENT to the same standard concept are the same procedure", async () => {
  await rejectsCode(w.app.setConfig(who.admin(S.orgId), "procedure_code_map" as never, [{ code: "CT-HEAD", system: "http://loinc.org", target: "24725-4" }], "x"), "INVALID_CONFIG");
  await rejectsCode(w.app.setConfig(who.admin(S.orgId), "procedure_code_map" as never, [{ code: "CT-HEAD", system: "loinc", target: "24725-4", reviewedBy: "rad-1" }], "x"), "INVALID_CONFIG");
  const t0 = await w.db.tenant(S.orgId, (c) => centreTerminology(c, S.orgId)); const same0 = sameProcedureVia(t0, S.orgId);
  assert.equal(same0("CT-HEAD", "ct-head"), true, "the same code"); assert.equal(same0("CT-HEAD", "CT-BRAIN-PLAIN"), false, "different codes without a reviewed mapping are not the same");
  await w.app.setConfig(who.admin(S.orgId), "procedure_code_map" as never, [
    { code: "CT-HEAD", system: "http://loinc.org", target: "24725-4", reviewedBy: "rad-1", display: { en: "CT Head WO contrast" } },
    { code: "CT-BRAIN-PLAIN", system: "http://loinc.org", target: "24725-4", reviewedBy: "rad-1" }], "reviewed by the lead radiologist (synthetic)");
  const t = await w.db.tenant(S.orgId, (c) => centreTerminology(c, S.orgId)); const same = sameProcedureVia(t, S.orgId);
  assert.equal(same("CT-HEAD", "CT-BRAIN-PLAIN"), true);
  const ranked = rankPriors({ examId: "now", modality: "CT", procedureCode: "CT-HEAD", performedAt: "2027-01-10T08:00:00Z" }, [{ examId: "old", modality: "MRI", procedureCode: "CT-BRAIN-PLAIN", performedAt: "2026-01-10T08:00:00Z", hasReport: true }], { sameProcedure: same });
  assert.equal(ranked[0]!.relevance, "SAME_PROCEDURE", "ranked as the same examination through the terminology");
  assert.equal(rankPriors({ examId: "now", modality: "CT", procedureCode: "CT-HEAD", performedAt: "2027-01-10T08:00:00Z" }, [{ examId: "old", modality: "MRI", procedureCode: "CT-BRAIN-PLAIN", performedAt: "2026-01-10T08:00:00Z", hasReport: true }], { includeOther: true })[0]!.relevance, "OTHER", "without the terminology: not the same");
});

test("search by name (Arabic or English) or code; DICOM modality code with display", async () => {
  const en = await w.app.searchCodes(who.reception(S.orgId), { text: "brain" }); assert.ok(en.results.some((r: any) => r.code === "CT-BRAIN-PLAIN"));
  const ar = await w.app.searchCodes(who.reception(S.orgId), { text: "مقطعية للمخ", lang: "ar" }); assert.ok(ar.results.some((r: any) => r.code === "CT-BRAIN-PLAIN"));
  const code = await w.app.searchCodes(who.reception(S.orgId), { text: "CT-HEAD" }); assert.equal(code.results[0]!.code, "CT-HEAD");
  assert.ok((await w.app.searchCodes(who.reception(S.orgId), { text: "tomography", system: "modality" })).results.some((r: any) => r.code === "CT" && r.system === "DCM"));
  const m = await w.app.modalityCode(who.reception(S.orgId), "MAMMO"); assert.equal(m.dicom, "MG"); assert.equal(m.display.ar, "تصوير الثدي الشعاعي");
  assert.equal((await w.app.modalityCode(who.reception(S.orgId), "DOPPLER")).relation, "NARROWER");
  await rejectsCode(w.app.searchCodes(who.reception(S.orgId), { text: "x" }), "INVALID_INPUT");
});
