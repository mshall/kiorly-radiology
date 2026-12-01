import { CONDITION_NAMES, SPECIALTY_NAMES, SURFACE_NAMES, SURFACE_CONDITIONS, TOOTH_CONDITIONS, dentitionTeeth, fdiToUniversal, fdiToPalmer, palmerDisplay, toothInfo, toothName, validSurfaces, hasFurcation, successorOf, PERIO_SITES } from "@kiorly/dental-domain";
import type { Op } from "./core.ts";

/** Static reference data for the workspaces: every tooth in the three numbering systems with Arabic and English names and the surfaces that exist on it. One source of truth, shared by web, staff app and patient app. */
export function catalogApi(op: Op) {
  const teeth = dentitionTeeth("MIXED").map((fdi) => {
    const t = toothInfo(fdi);
    return { fdi, universal: fdiToUniversal(fdi), palmer: fdiToPalmer(fdi), palmerDisplay: palmerDisplay(fdi), nameEn: toothName(fdi, "en"), nameAr: toothName(fdi, "ar"), primary: t.primary, arch: t.arch, side: t.side, type: t.type, quadrant: t.quadrant, position: t.position,
      surfaces: validSurfaces(fdi), furcation: hasFurcation(fdi), ...(t.primary ? { successor: successorOf(fdi) } : {}) };
  });
  const body = { teeth, surfaces: SURFACE_NAMES, conditions: CONDITION_NAMES, surfaceConditions: SURFACE_CONDITIONS, toothConditions: TOOTH_CONDITIONS, specialties: SPECIALTY_NAMES, perioSites: PERIO_SITES,
    materials: ["AMALGAM", "COMPOSITE", "GIC", "CERAMIC", "ZIRCONIA", "PFM", "GOLD", "TEMPORARY", "OTHER"], dentitions: ["PERMANENT", "PRIMARY", "MIXED"], numberings: ["FDI", "UNIVERSAL", "PALMER"] };
  return { localization: op({ name: "localization-catalog", perm: ["dental.view", "dental.admin", "dental.patient_service"] }, async () => body) };
}
