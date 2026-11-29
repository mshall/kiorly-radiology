/**
 * HL7 FHIR R4 mapping (canonical internal model -> FHIR resources). MAPPING ONLY: shapes are checked by `validateResource`
 * for required elements, status vocabularies and code systems, which is NOT conformance testing against a FHIR validator or a
 * partner system (Lab D-L09 position, repeated here). Resources carry pseudonymous keys only, never names, dates of birth or contact data.
 */
export const FHIR_VERSION = "4.0.1";
const SYS = { patientKey: "urn:kiorly:patient-key", accession: "urn:kiorly:accession", dicomModality: "http://dicom.nema.org/resources/ontology/DCM", referral: "urn:kiorly:referral", report: "urn:kiorly:report", trust: "urn:kiorly:referral-trust" };

export interface Resource { resourceType: string; id: string; [k: string]: unknown }

const priority = { ROUTINE: "routine", URGENT: "urgent", STAT: "stat" } as const;
const srStatus: Record<string, string> = { DRAFT: "draft", ISSUED: "active", UNVERIFIED_EXTERNAL: "draft", VERIFIED: "active", MANUALLY_CONFIRMED: "active", PARTIALLY_FULFILLED: "active", FULFILLED: "completed", CANCELLED: "revoked", EXPIRED: "revoked", REJECTED: "revoked", SUPERSEDED: "revoked" };
const apStatus: Record<string, string> = { REQUESTED: "proposed", CONFIRMED: "booked", CHECKED_IN: "arrived", COMPLETED: "fulfilled", NO_SHOW: "noshow", CANCELLED: "cancelled", RESCHEDULED: "cancelled", REJECTED: "cancelled" };

export interface ReferralItemIn { referralId: string; itemId: string; patientKey: string; modality: string; procedureCode: string; bodyRegion: string; laterality?: string; status: string; trust: string; priority: keyof typeof priority; clinicalIndication: string; referrerPractitionerId: string | null; authoredOn: string }
export function toServiceRequest(i: ReferralItemIn): Resource {
  return {
    resourceType: "ServiceRequest", id: `${i.referralId}-${i.itemId}`, status: srStatus[i.status] ?? "unknown", intent: "order", priority: priority[i.priority],
    identifier: [{ system: SYS.referral, value: i.referralId }],
    code: { coding: [{ system: "urn:kiorly:procedure", code: i.procedureCode }] },
    category: [{ coding: [{ system: SYS.dicomModality, code: i.modality }] }],
    subject: { identifier: { system: SYS.patientKey, value: i.patientKey } },
    ...(i.referrerPractitionerId ? { requester: { identifier: { system: "urn:kiorly:practitioner", value: i.referrerPractitionerId } } } : {}),
    bodySite: [{ text: i.bodyRegion + (i.laterality ? ` (${i.laterality})` : "") }], reasonCode: [{ text: i.clinicalIndication }], authoredOn: i.authoredOn,
    // an unverified paper referral is exposed as such and never as an attested order
    meta: { tag: [{ system: SYS.trust, code: i.trust }] },
  };
}

export interface BookingIn { bookingId: string; patientKey: string; state: string; start: string; end: string; serviceCode: string; locationId: string; referralId?: string }
export function toAppointment(i: BookingIn): Resource {
  return {
    resourceType: "Appointment", id: i.bookingId, status: apStatus[i.state] ?? "proposed", start: i.start, end: i.end,
    serviceType: [{ coding: [{ system: "urn:kiorly:service", code: i.serviceCode }] }],
    participant: [{ actor: { identifier: { system: SYS.patientKey, value: i.patientKey } }, status: "accepted" }, { actor: { reference: `Location/${i.locationId}` }, status: "accepted" }],
    ...(i.referralId ? { basedOn: [{ reference: `ServiceRequest/${i.referralId}` }] } : {}),
  };
}

export interface StudyIn { examId: string; patientKey: string; studyInstanceUid: string; accession: string; modality: string; instanceCount: number; seriesCount: number; started: string }
export function toImagingStudy(i: StudyIn): Resource {
  return {
    resourceType: "ImagingStudy", id: i.examId, status: "available",
    identifier: [{ system: "urn:dicom:uid", value: `urn:oid:${i.studyInstanceUid}` }, { system: SYS.accession, value: i.accession }],
    subject: { identifier: { system: SYS.patientKey, value: i.patientKey } }, started: i.started,
    modality: [{ system: SYS.dicomModality, code: i.modality }], numberOfSeries: i.seriesCount, numberOfInstances: i.instanceCount,
  };
}

export interface ReportIn { reportId: string; versionNo: number; kind: "ORIGINAL" | "ADDENDUM" | "AMENDMENT"; state: string; patientKey: string; issued: string | null; findings: string; impression: string; language: string; performerPractitionerId: string | null; studyId: string; supersedesVersionNo: number | null }
export function toDiagnosticReport(i: ReportIn): Resource {
  const status = i.state === "ENTERED_IN_ERROR" ? "entered-in-error" : ["DRAFT", "IN_REVIEW", "ASSIGNED", "UNASSIGNED"].includes(i.state) ? "preliminary"
    : i.kind === "AMENDMENT" ? "corrected" : i.kind === "ADDENDUM" ? "appended" : "final";
  const released = i.state === "SIGNED" || i.state === "RELEASED" || i.state === "SUPERSEDED";
  return {
    resourceType: "DiagnosticReport", id: `${i.reportId}-v${i.versionNo}`, status,
    identifier: [{ system: SYS.report, value: `${i.reportId}/${i.versionNo}` }],
    category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0074", code: "RAD" }] }],
    code: { coding: [{ system: "urn:kiorly:report-type", code: "imaging-report" }] },
    subject: { identifier: { system: SYS.patientKey, value: i.patientKey } },
    ...(released && i.issued ? { issued: i.issued } : {}),
    ...(i.performerPractitionerId ? { performer: [{ identifier: { system: "urn:kiorly:practitioner", value: i.performerPractitionerId } }] } : {}),
    imagingStudy: [{ reference: `ImagingStudy/${i.studyId}` }],
    conclusion: i.impression, language: i.language,
    presentedForm: [{ contentType: "text/plain", language: i.language, data: Buffer.from(i.findings).toString("base64") }],
    ...(i.state === "SUPERSEDED" ? { extension: [{ url: "urn:kiorly:superseded", valueBoolean: true }] } : {}),
  };
}

export function toBundle(resources: Resource[]): Resource {
  return { resourceType: "Bundle", id: "b", type: "collection", entry: resources.map((r) => ({ fullUrl: `urn:uuid:${r.resourceType}-${r.id}`, resource: r })) };
}

const REQUIRED: Record<string, string[]> = {
  ServiceRequest: ["status", "intent", "subject", "code"], Appointment: ["status", "participant"], ImagingStudy: ["status", "subject"], DiagnosticReport: ["status", "code", "subject"], Bundle: ["type"],
};
const STATUS: Record<string, string[]> = {
  ServiceRequest: ["draft", "active", "on-hold", "revoked", "completed", "entered-in-error", "unknown"],
  Appointment: ["proposed", "pending", "booked", "arrived", "fulfilled", "cancelled", "noshow", "entered-in-error", "checked-in", "waitlist"],
  ImagingStudy: ["registered", "available", "cancelled", "entered-in-error", "unknown"],
  DiagnosticReport: ["registered", "partial", "preliminary", "final", "amended", "corrected", "appended", "cancelled", "entered-in-error", "unknown"],
};
const FORBIDDEN_PHI = ["name", "birthDate", "telecom", "address", "photo"];
/** Structural checks only. Returns a list of problems (empty = passes this mapping check). */
export function validateResource(r: Resource): string[] {
  const out: string[] = [];
  if (!r.resourceType || !r.id) out.push("resourceType and id are required");
  for (const k of REQUIRED[r.resourceType] ?? []) if (r[k] === undefined) out.push(`${r.resourceType}.${k} is required`);
  const allowed = STATUS[r.resourceType]; if (allowed && !allowed.includes(String(r.status))) out.push(`${r.resourceType}.status "${String(r.status)}" is not in the FHIR value set`);
  const json = JSON.stringify(r); for (const k of FORBIDDEN_PHI) if (new RegExp(`"${k}"\\s*:`).test(json) && r.resourceType !== "Bundle") out.push(`direct identifier element "${k}" must not be present`);
  if (r.resourceType === "ImagingStudy" && !(r.modality as { system: string }[] | undefined)?.every((m) => m.system === SYS.dicomModality)) out.push("ImagingStudy.modality must use the DICOM modality code system");
  return out;
}
