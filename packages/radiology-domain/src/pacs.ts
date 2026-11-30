import { createHash } from "node:crypto";
import { DomainError } from "./errors.ts";

/**
 * Vendor-neutral PACS port (ADR-073). Orthanc, a commercial PACS or a provider-managed PACS are adapters behind it.
 * No binary pixel data crosses this interface into the transactional database: only references and metadata.
 */
export interface StudyRef { studyInstanceUid: string; accessionNumber: string; patientKey: string; modality: string; seriesCount: number; instanceCount: number }
export interface InstanceInput { sopInstanceUid: string; seriesInstanceUid: string; studyInstanceUid: string; accessionNumber: string; sha256: string; byteLength: number; /** Present on ingest so a real archive can persist it; never stored in the transactional DB. */ bytes?: Uint8Array }
export interface PacsAdapter {
  readonly name: string;
  /** What the adapter actually supports; absence means NOT supported (never assumed). */
  readonly supports: readonly ("C-STORE" | "C-FIND" | "C-MOVE" | "MWL" | "MPPS" | "QIDO-RS" | "WADO-RS" | "STOW-RS")[];
  store(i: InstanceInput): Promise<{ stored: boolean; duplicate: boolean }>;
  findStudiesByAccession(accessionNumber: string): Promise<StudyRef[]>;
}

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
