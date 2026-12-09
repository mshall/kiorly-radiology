import { createHash } from "node:crypto";
import { DomainError } from "./errors.ts";

/**
 * Vendor-neutral PACS port (ADR-073). Orthanc, a commercial PACS or a provider-managed PACS are adapters behind it.
 * No binary pixel data crosses this interface into the transactional database: only references and metadata.
 */
export interface StudyRef { studyInstanceUid: string; accessionNumber: string; patientKey: string; modality: string; seriesCount: number; instanceCount: number }
/** R01: a study the archive holds for a patient (patient-level query), with the date and description the archive reports. */
export interface ArchiveStudy extends StudyRef { studyDate: string | null; description: string | null }
export interface InstanceInput { sopInstanceUid: string; seriesInstanceUid: string; studyInstanceUid: string; accessionNumber: string; sha256: string; byteLength: number; /** Present on ingest so a real archive can persist it; never stored in the transactional DB. */ bytes?: Uint8Array }
export interface PacsAdapter {
  readonly name: string;
  /** What the adapter actually supports; absence means NOT supported (never assumed). */
  readonly supports: readonly ("C-STORE" | "C-FIND" | "C-MOVE" | "MWL" | "MPPS" | "QIDO-RS" | "WADO-RS" | "STOW-RS")[];
  store(i: InstanceInput): Promise<{ stored: boolean; duplicate: boolean }>;
  findStudiesByAccession(accessionNumber: string): Promise<StudyRef[]>;
  /** R01: the archive's studies for one patient (PatientID = the organisation-local patient key). Optional: an adapter without it is reported as not supporting archive priors. */
  findStudiesByPatient?(patientKey: string, o?: { limit?: number }): Promise<ArchiveStudy[]>;
  /** Study reconciliation: the archive's studies of one day (YYYY-MM-DD), to find images with no order. Optional: without it that list is reported as not supported. */
  findStudiesByDate?(date: string): Promise<ArchiveStudy[]>;
}
/** Most studies one day listing returns; a full page is reported as truncated. */
export const STUDY_DAY_LIMIT = 500;

/** Accession numbers: org-scoped, monotonic, not guessable from patient data. */
export function nextAccession(orgCode: string, sequence: number, year: number): string {
  if (!/^[A-Z0-9]{2,6}$/.test(orgCode)) throw new DomainError("ORG_CODE", "org code must be 2-6 uppercase alphanumerics");
  return `${orgCode}${year}${String(sequence).padStart(8, "0")}`;
}

export type ReconcileOutcome = "MATCHED" | "NO_STUDY" | "ACCESSION_UNKNOWN" | "PATIENT_MISMATCH" | "DUPLICATE_STUDY";
/** Study to examination reconciliation. A patient mismatch is NEVER auto-merged: it raises the identity hold on the exam. */
export function reconcileStudy(expected: { accessionNumber: string; patientKey: string }, found: StudyRef[]): ReconcileOutcome {
  const byAcc = found.filter((s) => s.accessionNumber === expected.accessionNumber);
  if (found.length === 0) return "NO_STUDY";
  if (byAcc.length === 0) return "ACCESSION_UNKNOWN";
  if (new Set(byAcc.map((s) => s.studyInstanceUid)).size > 1) return "DUPLICATE_STUDY";
  if (byAcc.some((s) => s.patientKey !== expected.patientKey)) return "PATIENT_MISMATCH";
  return "MATCHED";
}

export const integrity = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** Test double. Behaves like a PACS for ingest, duplicate and corruption handling; it is a SIMULATOR and proves nothing about real devices. */
export class SimulatedPacs implements PacsAdapter {
  readonly name = "simulated";
  readonly supports = ["C-STORE", "C-FIND", "QIDO-RS", "STOW-RS"] as const;
  private instances = new Map<string, InstanceInput>();
  private studyPatient = new Map<string, string>();
  failNext = false;
  registerStudyPatient(studyInstanceUid: string, patientKey: string) { this.studyPatient.set(studyInstanceUid, patientKey); }
  private archive: ArchiveStudy[] = [];
  /** Test fixture: a study the archive holds that was not acquired through this product (e.g. from before go-live). */
  addArchiveStudy(s: ArchiveStudy) { this.archive.push(s); }
  async findStudiesByPatient(patientKey: string, o: { limit?: number } = {}): Promise<ArchiveStudy[]> {
    if (this.failNext) { this.failNext = false; throw new DomainError("PACS_UNAVAILABLE", "simulated failure"); }
    const own = [...new Set([...this.instances.values()].map((i) => i.studyInstanceUid))].filter((u) => this.studyPatient.get(u) === patientKey)
      .map((u) => { const list = [...this.instances.values()].filter((i) => i.studyInstanceUid === u); return { studyInstanceUid: u, accessionNumber: list[0]!.accessionNumber, patientKey, modality: "OT", seriesCount: new Set(list.map((x) => x.seriesInstanceUid)).size, instanceCount: list.length, studyDate: null, description: null }; });
    return [...own, ...this.archive.filter((s) => s.patientKey === patientKey)].slice(0, o.limit ?? 200);
  }
  async findStudiesByDate(date: string): Promise<ArchiveStudy[]> {
    const uids = [...new Set([...this.instances.values()].map((i) => i.studyInstanceUid))];
    const sent = uids.map((u) => { const list = [...this.instances.values()].filter((i) => i.studyInstanceUid === u); return { studyInstanceUid: u, accessionNumber: list[0]!.accessionNumber, patientKey: this.studyPatient.get(u) ?? "UNKNOWN", modality: "OT", seriesCount: new Set(list.map((x) => x.seriesInstanceUid)).size, instanceCount: list.length, studyDate: date, description: null }; });
    return [...sent, ...this.archive.filter((s) => s.studyDate === date)].slice(0, STUDY_DAY_LIMIT);
  }
  async store(i: InstanceInput) {
    if (this.failNext) { this.failNext = false; throw new DomainError("PACS_UNAVAILABLE", "simulated failure"); }
    const prev = this.instances.get(i.sopInstanceUid);
    if (prev) {
      if (prev.sha256 !== i.sha256) throw new DomainError("INSTANCE_UID_CONFLICT", "same SOP instance UID with different content");
      return { stored: false, duplicate: true };
    }
    this.instances.set(i.sopInstanceUid, i);
    return { stored: true, duplicate: false };
  }
  async findStudiesByAccession(accessionNumber: string): Promise<StudyRef[]> {
    const by = new Map<string, InstanceInput[]>();
    for (const i of this.instances.values()) if (i.accessionNumber === accessionNumber) by.set(i.studyInstanceUid, [...(by.get(i.studyInstanceUid) ?? []), i]);
    return [...by].map(([uid, list]) => ({ studyInstanceUid: uid, accessionNumber, patientKey: this.studyPatient.get(uid) ?? "UNKNOWN", modality: "OT", seriesCount: new Set(list.map((x) => x.seriesInstanceUid)).size, instanceCount: list.length }));
  }
}

/** Ingest with integrity check: corrupted bytes are rejected before they reach the archive; retries are safe (duplicate = success). */
export async function ingestInstance(pacs: PacsAdapter, bytes: Uint8Array, meta: Omit<InstanceInput, "sha256" | "byteLength">, declaredSha256: string): Promise<{ stored: boolean; duplicate: boolean }> {
  const actual = integrity(bytes);
  if (actual !== declaredSha256) throw new DomainError("INTEGRITY_FAILED", "received bytes do not match the declared hash");
  return pacs.store({ ...meta, sha256: actual, byteLength: bytes.byteLength, bytes });
}
