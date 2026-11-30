import { createHash } from "node:crypto";
import { DomainError } from "./errors.ts";

/**
 * KVF 1.2 "specialty-charting": versioned, sealed chart snapshots keyed by site (a tooth, a periodontal site, a joint, a skin region).
 * The vertical owns the finding type and its validation; KVF owns versioning, immutability after signature, sealing and comparison.
 * A signed snapshot is never edited: an amendment is a new version that names the version it supersedes and why.
 */
export type SnapshotStatus = "DRAFT" | "SIGNED";
export interface ChartSnapshot<F> {
  chartId: string;
  kind: string;
  subjectRef: string;
  version: number;
  supersedesVersion: number | null;
  amendReason: string | null;
  status: SnapshotStatus;
  recordedBy: string;
  takenAt: string;
  findings: Readonly<Record<string, readonly F[]>>;
  signedBy: string | null;
  signedAt: string | null;
  sealSha256: string | null;
}

/** Stable JSON: sorted object keys, arrays kept in order. Used for sealing and comparison. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}

const sealBody = <F>(s: ChartSnapshot<F>) => canonicalJson({ chartId: s.chartId, kind: s.kind, subjectRef: s.subjectRef, version: s.version, supersedesVersion: s.supersedesVersion, amendReason: s.amendReason, recordedBy: s.recordedBy, takenAt: s.takenAt, findings: s.findings, signedBy: s.signedBy, signedAt: s.signedAt });

export function newDraft<F>(i: { chartId: string; kind: string; subjectRef: string; recordedBy: string; takenAt: string; findings?: Record<string, F[]>; from?: ChartSnapshot<F> }): ChartSnapshot<F> {
  if (i.from && i.from.status !== "SIGNED") throw new DomainError("BASE_NOT_SIGNED", "a new version starts from a signed snapshot");
  return {
    chartId: i.chartId, kind: i.kind, subjectRef: i.subjectRef, version: i.from ? i.from.version + 1 : 1, supersedesVersion: null, amendReason: null,
    status: "DRAFT", recordedBy: i.recordedBy, takenAt: i.takenAt, findings: structuredClone(i.findings ?? (i.from?.findings as Record<string, F[]>) ?? {}),
    signedBy: null, signedAt: null, sealSha256: null,
  };
}

/** Replaces the findings of one site in a DRAFT. Signed snapshots are immutable. */
export function setSite<F>(s: ChartSnapshot<F>, site: string, findings: readonly F[]): ChartSnapshot<F> {
  if (s.status !== "DRAFT") throw new DomainError("SIGNED_IMMUTABLE", "a signed chart snapshot cannot be edited; amend it");
  const next: Record<string, readonly F[]> = { ...s.findings };
  if (findings.length) next[site] = [...findings]; else delete next[site];
  return { ...s, findings: next };
}

export function signSnapshot<F>(s: ChartSnapshot<F>, by: string, at: string): ChartSnapshot<F> {
  if (s.status !== "DRAFT") throw new DomainError("SIGNED_IMMUTABLE", "already signed");
  if (!by) throw new DomainError("SIGNER_REQUIRED", "a credentialed signer is required");
  const signed: ChartSnapshot<F> = { ...s, status: "SIGNED", signedBy: by, signedAt: at };
  return { ...signed, sealSha256: createHash("sha256").update(sealBody(signed)).digest("hex") };
}

export function verifySeal<F>(s: ChartSnapshot<F>): boolean {
  return s.status === "SIGNED" && !!s.sealSha256 && createHash("sha256").update(sealBody(s)).digest("hex") === s.sealSha256;
}

/** Starts an amendment of a signed snapshot: a new DRAFT version that supersedes it, with a mandatory reason. */
export function amend<F>(s: ChartSnapshot<F>, reason: string, by: string, at: string): ChartSnapshot<F> {
  if (!reason?.trim()) throw new DomainError("AMEND_REASON_REQUIRED", "an amendment needs a reason");
  return { ...newDraft({ chartId: s.chartId, kind: s.kind, subjectRef: s.subjectRef, recordedBy: by, takenAt: at, from: s }), supersedesVersion: s.version, amendReason: reason.trim() };
}

export interface SiteDiff<F> { site: string; added: F[]; removed: F[] }
export interface SnapshotDiff<F> { fromVersion: number; toVersion: number; changed: SiteDiff<F>[]; unchangedSites: number }

/** Per-site comparison of two snapshots of the same chart. Findings are compared by canonical JSON (order-insensitive per site). */
export function diffSnapshots<F>(a: ChartSnapshot<F>, b: ChartSnapshot<F>): SnapshotDiff<F> {
  if (a.chartId !== b.chartId || a.subjectRef !== b.subjectRef) throw new DomainError("DIFFERENT_CHARTS", "only snapshots of the same chart and subject compare");
  const sites = [...new Set([...Object.keys(a.findings), ...Object.keys(b.findings)])].sort();
  const changed: SiteDiff<F>[] = []; let unchanged = 0;
  for (const site of sites) {
    const fa = a.findings[site] ?? []; const fb = b.findings[site] ?? [];
    const ka = new Map(fa.map((f) => [canonicalJson(f), f])); const kb = new Map(fb.map((f) => [canonicalJson(f), f]));
    const added = [...kb].filter(([k]) => !ka.has(k)).map(([, f]) => f);
    const removed = [...ka].filter(([k]) => !kb.has(k)).map(([, f]) => f);
    if (added.length || removed.length) changed.push({ site, added, removed }); else unchanged++;
  }
  return { fromVersion: a.version, toVersion: b.version, changed, unchangedSites: unchanged };
}
