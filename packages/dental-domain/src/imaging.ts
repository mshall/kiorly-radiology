import { DomainError } from "@kiorly/vertical-framework";
import { toothInfo } from "./numbering.ts";
import { equipmentUsable } from "./resources.ts";
import type { Equipment, EquipmentKind } from "./resources.ts";

/**
 * Dental imaging REUSES the Kiorly Radiology engine: in-clinic devices send studies through the outbound-only edge gateway to the
 * PACS adapter, and imaging done elsewhere is a radiology referral (RadiologyReferralIssued contract). No dental PACS, no viewer copy.
 */
export type DentalModality = "PERIAPICAL" | "BITEWING" | "OCCLUSAL" | "PANORAMIC" | "CEPHALOMETRIC" | "CBCT" | "INTRAORAL_PHOTO";
/** DICOM modality codes used by the radiology engine: IO intra-oral, PX panoramic, DX projection (ceph), CT for CBCT, XC photo. */
export const DICOM_MODALITY: Readonly<Record<DentalModality, string>> = { PERIAPICAL: "IO", BITEWING: "IO", OCCLUSAL: "IO", PANORAMIC: "PX", CEPHALOMETRIC: "DX", CBCT: "CT", INTRAORAL_PHOTO: "XC" };
const DEVICE: Readonly<Record<DentalModality, EquipmentKind | null>> = { PERIAPICAL: "XRAY_INTRAORAL", BITEWING: "XRAY_INTRAORAL", OCCLUSAL: "XRAY_INTRAORAL", PANORAMIC: "OPG", CEPHALOMETRIC: "OPG", CBCT: "CBCT", INTRAORAL_PHOTO: "INTRAORAL_SCANNER" };
export const IONISING_MODALITIES: ReadonlySet<DentalModality> = new Set(["PERIAPICAL", "BITEWING", "OCCLUSAL", "PANORAMIC", "CEPHALOMETRIC", "CBCT"]);

export type PregnancyScreen = "NOT_APPLICABLE" | "NOT_PREGNANT" | "PREGNANT" | "UNKNOWN";
export interface DentalImagingRequest {
  id: string; patientRef: string; modality: DentalModality; teeth: number[]; justification: string; requestedBy: string;
  route: "IN_CLINIC" | "RADIOLOGY_REFERRAL";
  pregnancy: PregnancyScreen;
  /** A dentist's documented decision to proceed when pregnancy is PREGNANT or UNKNOWN. */
  pregnancyOverride?: { by: string; reason: string };
  deviceId?: string;
}

export function validateImagingRequest(r: DentalImagingRequest, device: Equipment | undefined, now: string): string[] {
  const out: string[] = [];
  for (const t of r.teeth) { try { toothInfo(t); } catch { out.push(`invalid tooth ${t}`); } }
  if ((r.modality === "PERIAPICAL" || r.modality === "BITEWING") && !r.teeth.length) out.push(`${r.modality} needs the teeth of interest`);
  const ionising = IONISING_MODALITIES.has(r.modality);
  if (ionising && (r.justification ?? "").trim().length < 5) out.push("a clinical justification is required for every exposure");
  if (ionising && (r.pregnancy === "PREGNANT" || r.pregnancy === "UNKNOWN") && !(r.pregnancyOverride?.by && r.pregnancyOverride.reason.trim())) out.push("pregnancy screening: a dentist's documented decision is required");
  if (r.route === "IN_CLINIC") {
    if (!device) out.push("in-clinic imaging needs a device");
    else {
      if (device.kind !== DEVICE[r.modality]) out.push(`device ${device.kind} cannot take ${r.modality}`);
      const u = equipmentUsable(device, now); if (!u.usable) out.push(...u.reasons.map((x) => `device: ${x}`));
    }
  }
  return out;
}

/** Payload for the radiology engine's referral port (RadiologyReferralIssued contract fields are filled by the Clinic emitter). */
export function toRadiologyReferral(r: DentalImagingRequest): { referralId: string; patientRef: string; modalityCode: string; bodyPart: "TEETH" | "JAW" | "SKULL"; teethFdi: number[]; clinicalIndication: string; dentalModality: DentalModality } {
  if (r.route !== "RADIOLOGY_REFERRAL") throw new DomainError("NOT_A_REFERRAL", "in-clinic imaging is not referred");
  return { referralId: r.id, patientRef: r.patientRef, modalityCode: DICOM_MODALITY[r.modality], bodyPart: r.modality === "CEPHALOMETRIC" ? "SKULL" : r.modality === "PANORAMIC" || r.modality === "CBCT" ? "JAW" : "TEETH", teethFdi: [...r.teeth], clinicalIndication: r.justification, dentalModality: r.modality };
}

/** A study returned by the radiology engine (reference only, pixels stay in PACS) linked to teeth for the chart. */
export interface LinkedStudy { studyInstanceUid: string; modality: DentalModality; takenAt: string; teeth: number[]; accession?: string }
export function imagingAvailableFor(studies: readonly LinkedStudy[], maxAgeDays: number, now: string, tooth?: number): DentalModality[] {
  const min = Date.parse(now) - maxAgeDays * 86_400_000;
  return [...new Set(studies.filter((s) => Date.parse(s.takenAt) >= min && (tooth === undefined || !s.teeth.length || s.teeth.includes(tooth))).map((s) => s.modality))];
}
