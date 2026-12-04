import { normaliseSearchText } from "@kiorex/contracts";
import { terminology } from "@kiorex/engines";
type Terminology = terminology.Terminology;
import { DomainError, MODALITIES } from "@kiorly/radiology-domain";
import type { ModalityId } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import type { Tx } from "./db.ts";
import type { Deps } from "./deps.ts";

/**
 * E20 clinical terminology on the shared @kiorex/engines Terminology (instead of comparing local codes as text):
 *  - DICOM modality codes (DCM, CID 29; an open code system) with Arabic and English display, and Radiology's modality ids mapped to them;
 *  - the centre's own procedure codes (its services) as a local code system;
 *  - the centre's reviewed mappings of its procedure codes to a standard system (config `procedure_code_map`, e.g. LOINC/RSNA Radiology Playbook),
 *    each naming the person who reviewed it; nothing is mapped automatically.
 * Uses: "same procedure" for prior studies (two codes that map to the same standard concept), code search for staff. The LOINC/RSNA Radiology Playbook
 * (contracts 1.70.0 RAD_LOINC_PLAYBOOK, synced by reference-sync.ts) is searched as system LOINC; it stays empty until both licences are recorded.
 */
export const DCM = "http://dicom.nema.org/resources/ontology/DCM";
export const LOCAL_MODALITY = "urn:kiorly:radiology:modality";
export const procedureSystem = (orgId: string) => `urn:kiorly:radiology:procedure:${orgId}`;
const DCM_DISPLAY: Record<string, { en: string; ar: string }> = {
  CR: { en: "Computed radiography", ar: "التصوير الشعاعي المحوسب" }, MR: { en: "Magnetic resonance", ar: "الرنين المغناطيسي" }, CT: { en: "Computed tomography", ar: "الأشعة المقطعية" },
  US: { en: "Ultrasound", ar: "الموجات فوق الصوتية" }, MG: { en: "Mammography", ar: "تصوير الثدي الشعاعي" }, BMD: { en: "Bone mineral densitometry", ar: "قياس كثافة العظام" },
  PX: { en: "Panoramic X-ray", ar: "الأشعة البانورامية" }, PT: { en: "Positron emission tomography", ar: "التصوير المقطعي بالإصدار البوزيتروني" }, NM: { en: "Nuclear medicine", ar: "الطب النووي" },
  RF: { en: "Radio fluoroscopy", ar: "التنظير الشعاعي" }, XA: { en: "X-ray angiography", ar: "تصوير الأوعية بالأشعة" },
};
export interface CodeMapEntry { code: string; system: string; target: string; relation?: "EQUIVALENT" | "BROADER" | "NARROWER"; reviewedBy: string; display?: { en?: string; ar?: string } }
export function checkCodeMap(v: unknown): void {
  const bad = (m: string) => { throw new DomainError("INVALID_CONFIG", `procedure code map: ${m}`); };
  if (!Array.isArray(v) || v.length > 2000) bad("a list of mappings");
  const seen = new Set<string>();
  for (const e of v as CodeMapEntry[]) {
    if (typeof e?.code !== "string" || !e.code.trim() || typeof e.system !== "string" || !/^(https?:\/\/|urn:)/.test(e.system) || typeof e.target !== "string" || !e.target.trim()) bad("each mapping has code, a system URI and a target code");
    if (e.relation !== undefined && !["EQUIVALENT", "BROADER", "NARROWER"].includes(e.relation)) bad("relation is EQUIVALENT, BROADER or NARROWER");
    if (typeof e.reviewedBy !== "string" || !e.reviewedBy.trim()) bad("each mapping names who reviewed it");
    const k = `${e.code}|${e.system}`; if (seen.has(k)) bad(`${e.code} is mapped twice to ${e.system}`); seen.add(k);
  }
}
/** The centre's terminology: DCM modality codes, its modality ids, its procedure codes and its reviewed mappings. */
export async function centreTerminology(c: Tx, orgId: string): Promise<Terminology & { mappedSystems: string[] }> {
  const t = new terminology.Terminology();
  t.addSystem({ id: DCM, name: "DICOM Controlled Terminology (modality, CID 29)", version: "2024", licence: "OPEN" });
  t.addSystem({ id: LOCAL_MODALITY, name: "Kiorly Radiology modality", version: "1", licence: "OPEN" });
  for (const [code, d] of Object.entries(DCM_DISPLAY)) t.addConcept({ system: DCM, code, display: d, active: true });
  for (const m of Object.values(MODALITIES)) {
    t.addConcept({ system: LOCAL_MODALITY, code: m.id, display: { en: m.id, ar: DCM_DISPLAY[m.dicomCode]?.ar ?? m.id }, active: true });
    t.addMapping({ from: { system: LOCAL_MODALITY, code: m.id }, to: { system: DCM, code: m.dicomCode }, relation: m.id === "DOPPLER" || m.id === "CBCT" || m.id === "SPECT" ? "NARROWER" : "EQUIVALENT", confidence: 1, reviewedBy: "dicom-cid-29" });
  }
  const sys = procedureSystem(orgId); t.addSystem({ id: sys, name: "Centre procedure codes", version: "live", licence: "OPEN" });
  const services = (await c.query("select code, name_en, name_ar, modality from services where org_id=$1", [orgId])).rows;
  for (const s of services) t.addConcept({ system: sys, code: s.code, display: { en: s.name_en, ar: s.name_ar || s.name_en }, active: true });
  const map = ((await c.query("select value from config_versions where org_id=$1 and key='procedure_code_map' order by version desc limit 1", [orgId])).rows[0]?.value ?? []) as CodeMapEntry[];
  const targets = new Set<string>();
  for (const e of map) {
    if (!targets.has(e.system)) { t.addSystem({ id: e.system, name: e.system, version: "centre-mapped", licence: "OPEN" }); targets.add(e.system); }
    t.addConcept({ system: e.system, code: e.target, display: { en: e.display?.en ?? e.target, ar: e.display?.ar ?? e.display?.en ?? e.target }, active: true });
    t.addMapping({ from: { system: sys, code: e.code }, to: { system: e.system, code: e.target }, relation: e.relation ?? "EQUIVALENT", confidence: 1, reviewedBy: e.reviewedBy });
  }
  return Object.assign(t, { mappedSystems: [...targets] });
}
/** Same examination: the same code, or two codes the centre mapped EQUIVALENT to the same concept of the same standard system. */
export function sameProcedureVia(t: Terminology & { mappedSystems: string[] }, orgId: string): (a: string, b: string) => boolean {
  const sys = procedureSystem(orgId);
  const targets = (code: string) => new Set(t.mappedSystems.flatMap((target) => t.translate(sys, code, target, 1)).filter((m) => m.relation === "EQUIVALENT").map((m) => `${m.to.system}|${m.to.code}`));
  return (a, b) => { if (a.trim().toUpperCase() === b.trim().toUpperCase()) return true; const ta = targets(a); if (!ta.size) return false; for (const x of targets(b)) if (ta.has(x)) return true; return false; };
}

export function terminologyApi(d: Deps) {
  const { db } = d;
  /** Staff code search: the centre's procedures and the DICOM modalities, in Arabic or English. */
  async function searchCodes(p: Principal, q: { text?: string; lang?: string; system?: string }) {
    requirePermission(p, "radiology.view");
    const text = String(q.text ?? "").trim(); if (text.length < 2 || text.length > 80) throw new DomainError("INVALID_INPUT", "search text is 2 to 80 characters");
    return db.tenant(p.orgId, async (c) => {
      const t = await centreTerminology(c, p.orgId); const lang = q.lang === "ar" ? "ar" : "en";
      const systems = q.system === "modality" ? [DCM] : q.system === "procedure" ? [procedureSystem(p.orgId)] : q.system === "loinc" ? [] : [procedureSystem(p.orgId), DCM];
      // the Playbook (platform list, active items only): exact LOINC number first, then the normalised Arabic and English text
      const loinc = q.system === undefined || q.system === "loinc" ? (await c.query("select loinc_num, name_en, name_ar, rpid, modality from reference_rad_procedures where status='ACTIVE' and (loinc_num=$1 or search_text like '%' || $2 || '%') order by (loinc_num=$1) desc, name_en limit 25", [text, normaliseSearchText(text)])).rows : [];
      const exact = systems.map((s) => t.lookup(s, text) ?? t.lookup(s, text.toUpperCase())).filter((x): x is NonNullable<typeof x> => !!x);
      const found = [...exact, ...systems.flatMap((s) => t.search(s, text, lang).slice(0, 25))].filter((x, i, a) => a.findIndex((y) => y.system === x.system && y.code === x.code) === i);
      return { results: [...found.map((x) => ({ system: x.system === DCM ? "DCM" : "PROCEDURE", code: x.code, display: x.display[lang] ?? x.display.en, active: x.active })),
        ...loinc.map((r) => ({ system: "LOINC", code: r.loinc_num as string, display: (lang === "ar" ? r.name_ar : null) ?? r.name_en, active: true, rpid: r.rpid ?? null, modality: r.modality ?? null }))] };
    });
  }
  /** The DICOM modality code and display for a Radiology modality id. */
  async function modalityCode(p: Principal, modality: string) {
    requirePermission(p, "radiology.view");
    if (!(modality in MODALITIES)) throw new DomainError("NOT_FOUND", "modality");
    return db.tenant(p.orgId, async (c) => {
      const t = await centreTerminology(c, p.orgId); const m = t.translate(LOCAL_MODALITY, modality as ModalityId, DCM)[0]!;
      return { modality, dicom: m.to.code, relation: m.relation, display: t.lookup(DCM, m.to.code)!.display };
    });
  }
  return { searchCodes, modalityCode };
}
