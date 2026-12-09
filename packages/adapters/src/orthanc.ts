import { DomainError, STUDY_DAY_LIMIT } from "@kiorly/radiology-domain";
import type { ArchiveStudy, PacsAdapter, InstanceInput, StudyRef } from "@kiorly/radiology-domain";

/**
 * Orthanc REST adapter behind the vendor-neutral PACS port (ADR-073).
 * Orthanc is GPL-3.0: it is only ever reached over HTTP as a separate service, never linked or bundled.
 * Verified here against an in-process fake of the documented REST shape ONLY. Not validated against a real Orthanc build,
 * a real modality or a real DICOM network. Credentials come from the caller; nothing is defaulted.
 */
export interface OrthancOptions { baseUrl: string; username: string; password: string; fetch?: typeof fetch; timeoutMs?: number }

export class OrthancAdapter implements PacsAdapter {
  readonly name = "orthanc-rest";
  /** C-STORE/C-FIND are DICOM-network features of the server, not of this REST client; only what this client calls is claimed. */
  readonly supports = ["QIDO-RS", "STOW-RS"] as const;
  private readonly o: Required<Omit<OrthancOptions, "fetch">> & { fetch: typeof fetch };
  constructor(o: OrthancOptions) {
    if (!o.baseUrl || !o.username || !o.password) throw new DomainError("PACS_CONFIG", "baseUrl, username and password are required (no defaults)");
    if (!/^https:\/\//.test(o.baseUrl) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(o.baseUrl)) throw new DomainError("PACS_CONFIG", "plain HTTP is allowed only for localhost");
    this.o = { timeoutMs: 10_000, fetch: globalThis.fetch, ...o, baseUrl: o.baseUrl.replace(/\/$/, "") };
  }
  private async call(path: string, init: RequestInit): Promise<any> {
    const auth = "Basic " + Buffer.from(`${this.o.username}:${this.o.password}`).toString("base64");
    let res: Response;
    try { res = await this.o.fetch(this.o.baseUrl + path, { ...init, headers: { authorization: auth, ...(init.headers as Record<string, string>) }, signal: AbortSignal.timeout(this.o.timeoutMs) }); }
    catch { throw new DomainError("PACS_UNAVAILABLE", "archive not reachable"); }
    if (res.status >= 500) throw new DomainError("PACS_UNAVAILABLE", `archive error ${res.status}`);
    if (res.status === 401 || res.status === 403) throw new DomainError("PACS_CONFIG", "archive rejected the credentials");
    if (!res.ok) throw new DomainError("PACS_REJECTED", `archive refused the request (${res.status})`);
    return res.json();
  }
  async store(i: InstanceInput): Promise<{ stored: boolean; duplicate: boolean }> {
    if (!i.bytes) throw new DomainError("PACS_CONFIG", "instance bytes are required for a real archive");
    const out = await this.call("/instances", { method: "POST", headers: { "content-type": "application/dicom" }, body: i.bytes as unknown as BodyInit });
    if (out.Status === "AlreadyStored") return { stored: false, duplicate: true };
    if (out.Status === "Success") return { stored: true, duplicate: false };
    throw new DomainError("PACS_REJECTED", "unexpected archive answer");
  }
  async findStudiesByDate(date: string): Promise<ArchiveStudy[]> {
    const rows: any[] = await this.call("/tools/find", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ Level: "Study", Expand: true, Limit: STUDY_DAY_LIMIT, Query: { StudyDate: date.replaceAll("-", "") } }) });
    return rows.map((r) => ({
      studyInstanceUid: String(r.MainDicomTags?.StudyInstanceUID ?? ""), accessionNumber: String(r.MainDicomTags?.AccessionNumber ?? ""),
      patientKey: String(r.PatientMainDicomTags?.PatientID ?? "UNKNOWN"), modality: String(r.MainDicomTags?.ModalitiesInStudy ?? "OT"),
      seriesCount: Array.isArray(r.Series) ? r.Series.length : 0, instanceCount: Number(r.Statistics?.CountInstances ?? 0), studyDate: date, description: String(r.MainDicomTags?.StudyDescription ?? "") || null,
    })).filter((s) => s.studyInstanceUid);
  }
  async findStudiesByAccession(accessionNumber: string): Promise<StudyRef[]> {
    const rows: any[] = await this.call("/tools/find", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ Level: "Study", Expand: true, Query: { AccessionNumber: accessionNumber } }) });
    return rows.map((r) => ({
      studyInstanceUid: String(r.MainDicomTags?.StudyInstanceUID ?? ""), accessionNumber: String(r.MainDicomTags?.AccessionNumber ?? ""),
      patientKey: String(r.PatientMainDicomTags?.PatientID ?? "UNKNOWN"), modality: String(r.MainDicomTags?.ModalitiesInStudy ?? "OT"),
      seriesCount: Array.isArray(r.Series) ? r.Series.length : 0, instanceCount: Number(r.Statistics?.CountInstances ?? 0),
    })).filter((s) => s.studyInstanceUid);
  }
}
