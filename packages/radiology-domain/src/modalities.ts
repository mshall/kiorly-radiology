import type { ValidationStatus } from "@kiorly/vertical-framework";

export type ModalityId = "XRAY" | "MRI" | "CT" | "US" | "DOPPLER" | "MAMMO" | "DEXA" | "DENTAL_PANORAMIC" | "CBCT" | "PET" | "SPECT" | "NUCLEAR_MEDICINE" | "FLUORO" | "ANGIO";
export interface ModalityDef { id: ModalityId; dicomCode: string; ionizing: boolean; contrastPossible: boolean; pregnancyScreening: boolean; mriSafetyScreening: boolean; selfBookingAllowedByDefault: false }

const m = (id: ModalityId, dicomCode: string, o: Partial<Omit<ModalityDef, "id" | "dicomCode" | "selfBookingAllowedByDefault">>): ModalityDef =>
  ({ id, dicomCode, ionizing: false, contrastPossible: false, pregnancyScreening: false, mriSafetyScreening: false, selfBookingAllowedByDefault: false, ...o });

/** Static catalogue. `selfBookingAllowedByDefault` is the literal false for every modality: self-booking is a country policy decision (FD-R03), fail-safe until decided. */
export const MODALITIES: Record<ModalityId, ModalityDef> = {
  XRAY: m("XRAY", "CR", { ionizing: true, pregnancyScreening: true }),
  MRI: m("MRI", "MR", { contrastPossible: true, mriSafetyScreening: true, pregnancyScreening: true }),
  CT: m("CT", "CT", { ionizing: true, contrastPossible: true, pregnancyScreening: true }),
  US: m("US", "US", {}),
  DOPPLER: m("DOPPLER", "US", {}),
  MAMMO: m("MAMMO", "MG", { ionizing: true, pregnancyScreening: true }),
  DEXA: m("DEXA", "BMD", { ionizing: true, pregnancyScreening: true }),
  DENTAL_PANORAMIC: m("DENTAL_PANORAMIC", "PX", { ionizing: true, pregnancyScreening: true }),
  CBCT: m("CBCT", "CT", { ionizing: true, pregnancyScreening: true }),
  PET: m("PET", "PT", { ionizing: true, contrastPossible: true, pregnancyScreening: true }),
  SPECT: m("SPECT", "NM", { ionizing: true, pregnancyScreening: true }),
  NUCLEAR_MEDICINE: m("NUCLEAR_MEDICINE", "NM", { ionizing: true, pregnancyScreening: true }),
  FLUORO: m("FLUORO", "RF", { ionizing: true, contrastPossible: true, pregnancyScreening: true }),
  ANGIO: m("ANGIO", "XA", { ionizing: true, contrastPossible: true, pregnancyScreening: true }),
};

export interface OfferedModality {
  modality: ModalityId;
  equipmentIds: string[];
  /** Licence on file for the modality where the country requires one (ionizing). */
  licenceRecorded: boolean;
  qualifiedStaffIds: string[];
  /** Integration evidence; defaults NOT_VALIDATED and is never raised by this code. */
  integrationValidation: ValidationStatus;
}

/**
 * An organisation may OFFER a modality only with equipment, qualified staff and (for ionizing) a recorded licence.
 * `claimableAsIntegrated` is true only for HARDWARE_VALIDATED: the UI must not imply an operational integration otherwise.
 */
export function modalityOffering(o: OfferedModality): { offerable: boolean; blockers: string[]; claimableAsIntegrated: boolean } {
  const blockers: string[] = [];
  if (o.equipmentIds.length === 0) blockers.push("NO_EQUIPMENT");
  if (o.qualifiedStaffIds.length === 0) blockers.push("NO_QUALIFIED_STAFF");
  if (MODALITIES[o.modality].ionizing && !o.licenceRecorded) blockers.push("LICENCE_NOT_RECORDED");
  return { offerable: blockers.length === 0, blockers, claimableAsIntegrated: blockers.length === 0 && o.integrationValidation === "HARDWARE_VALIDATED" };
}

/** Fail-safe: self-booking only when a country policy lists the modality AND the modality is not ionizing unless the policy says so explicitly. */
export function selfBookingAllowed(modality: ModalityId, countryPolicyAllowList: readonly ModalityId[] | undefined): boolean {
  return !!countryPolicyAllowList && countryPolicyAllowList.includes(modality);
}
