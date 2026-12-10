import { assessRegistrationMode, type CompletenessRecordExtended } from "@kiorex/patient-identity";

/**
 * Temporary, dependent and international registration (V4.3 sections 21 to 24). The shared engine decides what each needs; nothing is filled
 * in for the caller, and recording a guardian grants no access to anything. A travel document number is never kept, only its last four.
 */
export const REGISTRATION_MODES = ["D_TEMPORARY_UNKNOWN", "E_AUTHORIZED_REPRESENTATIVE", "F_INTERNATIONAL"] as const;
export interface RegistrationInput {
  mode: (typeof REGISTRATION_MODES)[number];
  approxAgeYears?: number;
  representative?: { name?: string; relationship?: string };
  travelDocument?: { type?: string; number?: string; issuingCountry?: string };
}
export interface Registration {
  mode: RegistrationInput["mode"];
  /** A temporary record that still lacks something: care is not blocked, the desk completes it later. */
  provisional: boolean;
  approxAgeYears?: number;
  representative?: { name: string; relationship: string };
  travelDocument?: { type: string; issuingCountry: string; numberLast4: string };
}

export function assessRegistration(
  vertical: "lab" | "pharmacy" | "radiology",
  patient: { name: string; dob?: string | null; sex?: string | null },
  input: RegistrationInput,
): { ok: true; registration: Registration } | { ok: false; missing: string[] } {
  if (!(REGISTRATION_MODES as readonly string[]).includes(input?.mode)) return { ok: false, missing: ["mode"] };
  const sex = patient.sex === "M" ? "male" : patient.sex === "F" ? "female" : patient.sex === "OTHER" ? "other" : undefined;
  const text = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 80) : "");
  const rep = { name: text(input.representative?.name), relationship: text(input.representative?.relationship) };
  const doc = { type: text(input.travelDocument?.type) || "PASSPORT", number: text(input.travelDocument?.number), issuingCountry: text(input.travelDocument?.issuingCountry).toUpperCase() };
  const age = Number.isInteger(input.approxAgeYears) && input.approxAgeYears! >= 0 && input.approxAgeYears! <= 120 ? input.approxAgeYears : undefined;
  const record = {
    nameEn: patient.name, ...(patient.dob ? { dob: patient.dob } : {}), ...(sex ? { sex } : {}), ...(age !== undefined ? { approxAgeYears: age } : {}),
    representative: rep, travelDocument: doc,
  } as CompletenessRecordExtended;
  const a = assessRegistrationMode(record, vertical, input.mode);
  if (a.blocking) return { ok: false, missing: a.missingRequired };
  return {
    ok: true,
    registration: {
      mode: input.mode,
      provisional: a.provisional,
      ...(age !== undefined && !patient.dob ? { approxAgeYears: age } : {}),
      ...(input.mode === "E_AUTHORIZED_REPRESENTATIVE" ? { representative: rep } : {}),
      ...(input.mode === "F_INTERNATIONAL" ? { travelDocument: { type: doc.type, issuingCountry: doc.issuingCountry, numberLast4: doc.number.slice(-4) } } : {}),
    },
  };
}
