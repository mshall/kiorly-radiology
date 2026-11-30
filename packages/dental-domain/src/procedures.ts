import type { Specialty } from "./specialties.ts";

/**
 * Kiorly dental procedure catalogue. Codes are Kiorly's own (KD-*): no licensed external code set (for example CDT) is embedded.
 * An organisation may map each code to an external code and MUST supply its own prices: the engine never invents a price.
 */
export type ProcedureCategory = "DIAGNOSTIC" | "PREVENTIVE" | "RESTORATIVE" | "ENDODONTIC" | "PERIODONTAL" | "PROSTHETIC" | "IMPLANT" | "SURGICAL" | "ORTHODONTIC";
export interface ProcedureDef {
  code: string; category: ProcedureCategory; specialty: Specialty; nameEn: string; nameAr: string;
  scope: "TOOTH" | "SURFACES" | "QUADRANT" | "ARCH" | "MOUTH";
  defaultSessions: number;
  /** Allowed on a tooth charted MISSING (it replaces the tooth). */
  replacesMissingTooth?: boolean;
  /** Creates an external dental lab work order. */
  labWork?: boolean;
  /** Imaging required before starting (any of these modalities, from a study linked to the patient). */
  requiresImaging?: ("PERIAPICAL" | "BITEWING" | "PANORAMIC" | "CBCT" | "CEPHALOMETRIC")[];
  /** Irreversible or surgical: written consent per item is mandatory. */
  requiresConsent?: boolean;
}
export const PROCEDURES: readonly ProcedureDef[] = [
  { code: "KD-EXAM", category: "DIAGNOSTIC", specialty: "GENERAL", nameEn: "Comprehensive examination", nameAr: "فحص شامل", scope: "MOUTH", defaultSessions: 1 },
  { code: "KD-SCALE", category: "PREVENTIVE", specialty: "GENERAL", nameEn: "Scaling and polishing", nameAr: "تنظيف الجير والتلميع", scope: "MOUTH", defaultSessions: 1 },
  { code: "KD-FLUOR", category: "PREVENTIVE", specialty: "PEDIATRIC", nameEn: "Fluoride varnish", nameAr: "ورنيش الفلورايد", scope: "MOUTH", defaultSessions: 1 },
  { code: "KD-SEAL", category: "PREVENTIVE", specialty: "PEDIATRIC", nameEn: "Fissure sealant", nameAr: "حشو وقائي للشقوق", scope: "SURFACES", defaultSessions: 1 },
  { code: "KD-FILL-COMP", category: "RESTORATIVE", specialty: "GENERAL", nameEn: "Composite restoration", nameAr: "حشو تجميلي (كومبوزيت)", scope: "SURFACES", defaultSessions: 1 },
  { code: "KD-FILL-GIC", category: "RESTORATIVE", specialty: "GENERAL", nameEn: "Glass ionomer restoration", nameAr: "حشو زجاجي أيونومر", scope: "SURFACES", defaultSessions: 1 },
  { code: "KD-PULPOTOMY", category: "ENDODONTIC", specialty: "PEDIATRIC", nameEn: "Pulpotomy (primary tooth)", nameAr: "بتر اللب (سن لبني)", scope: "TOOTH", defaultSessions: 1 },
  { code: "KD-RCT", category: "ENDODONTIC", specialty: "ENDODONTICS", nameEn: "Root canal treatment", nameAr: "علاج العصب", scope: "TOOTH", defaultSessions: 2, requiresImaging: ["PERIAPICAL", "CBCT"], requiresConsent: true },
  { code: "KD-SRP-Q", category: "PERIODONTAL", specialty: "PERIODONTICS", nameEn: "Root surface debridement, per quadrant", nameAr: "تنظيف جذور اللثة لكل ربع", scope: "QUADRANT", defaultSessions: 1 },
  { code: "KD-PERIO-MAINT", category: "PERIODONTAL", specialty: "PERIODONTICS", nameEn: "Periodontal maintenance", nameAr: "متابعة علاج اللثة", scope: "MOUTH", defaultSessions: 1 },
  { code: "KD-CROWN", category: "PROSTHETIC", specialty: "PROSTHODONTICS", nameEn: "Crown", nameAr: "تاج", scope: "TOOTH", defaultSessions: 2, labWork: true, requiresConsent: true },
  { code: "KD-BRIDGE-PONTIC", category: "PROSTHETIC", specialty: "PROSTHODONTICS", nameEn: "Bridge pontic", nameAr: "سن جسر معلق", scope: "TOOTH", defaultSessions: 2, labWork: true, replacesMissingTooth: true, requiresConsent: true },
  { code: "KD-DENTURE-C", category: "PROSTHETIC", specialty: "PROSTHODONTICS", nameEn: "Complete denture", nameAr: "طقم أسنان كامل", scope: "ARCH", defaultSessions: 4, labWork: true, requiresConsent: true },
  { code: "KD-IMPLANT", category: "IMPLANT", specialty: "IMPLANTOLOGY", nameEn: "Implant placement", nameAr: "زراعة سن", scope: "TOOTH", defaultSessions: 1, replacesMissingTooth: true, requiresImaging: ["CBCT", "PANORAMIC"], requiresConsent: true },
  { code: "KD-IMPLANT-CROWN", category: "IMPLANT", specialty: "IMPLANTOLOGY", nameEn: "Implant-supported crown", nameAr: "تاج على زرعة", scope: "TOOTH", defaultSessions: 2, labWork: true, replacesMissingTooth: true, requiresConsent: true },
  { code: "KD-EXTRACT", category: "SURGICAL", specialty: "ORAL_SURGERY", nameEn: "Extraction", nameAr: "خلع", scope: "TOOTH", defaultSessions: 1, requiresImaging: ["PERIAPICAL", "PANORAMIC", "CBCT"], requiresConsent: true },
  { code: "KD-EXTRACT-SURG", category: "SURGICAL", specialty: "ORAL_SURGERY", nameEn: "Surgical extraction", nameAr: "خلع جراحي", scope: "TOOTH", defaultSessions: 1, requiresImaging: ["PANORAMIC", "CBCT"], requiresConsent: true },
  { code: "KD-BIOPSY", category: "SURGICAL", specialty: "ORAL_SURGERY", nameEn: "Soft-tissue biopsy (sent to a pathology laboratory)", nameAr: "أخذ عينة نسيج (ترسل لمعمل باثولوجي)", scope: "MOUTH", defaultSessions: 1, requiresConsent: true },
  { code: "KD-ORTHO-FIXED", category: "ORTHODONTIC", specialty: "ORTHODONTICS", nameEn: "Fixed appliance treatment", nameAr: "تقويم ثابت", scope: "MOUTH", defaultSessions: 18, requiresImaging: ["CEPHALOMETRIC", "PANORAMIC"], requiresConsent: true },
  { code: "KD-ORTHO-ALIGNER", category: "ORTHODONTIC", specialty: "ORTHODONTICS", nameEn: "Clear aligner treatment", nameAr: "تقويم شفاف", scope: "MOUTH", defaultSessions: 10, labWork: true, requiresImaging: ["CEPHALOMETRIC", "PANORAMIC"], requiresConsent: true },
  { code: "KD-RETAINER", category: "ORTHODONTIC", specialty: "ORTHODONTICS", nameEn: "Retainer", nameAr: "مثبت تقويم", scope: "ARCH", defaultSessions: 1, labWork: true },
];
const BY = new Map(PROCEDURES.map((p) => [p.code, p]));
export function procedure(code: string): ProcedureDef | undefined { return BY.get(code); }
