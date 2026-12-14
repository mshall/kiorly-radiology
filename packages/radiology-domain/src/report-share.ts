/**
 * V5 P1 radiology share rules (synthetic, flags OFF): expiring / revoked links, and an amendment
 * must be served instead of a superseded pinned version. Extracted from RIS share behaviour.
 */
import type { ReportVersion } from "./reporting.ts";

export type ShareAudience = "PATIENT" | "REFERRER" | "THIRD_PARTY";

export interface ReportShare {
  id: string;
  reportId: string;
  versionNo: number;
  audience: ShareAudience;
  expiresAt: string;
  revokedAt: string | null;
}

export function openShareDocument(
  share: ReportShare,
  versions: readonly ReportVersion[],
  now: string,
): { versionNo: number; kind: ReportVersion["kind"] } {
  if (share.revokedAt || Date.parse(share.expiresAt) <= Date.parse(now)) {
    throw Object.assign(new Error("NOT_FOUND"), { code: "NOT_FOUND" });
  }
  const pinned = versions.find((v) => v.reportId === share.reportId && v.versionNo === share.versionNo);
  const latestReleased = [...versions]
    .filter((v) => v.reportId === share.reportId && v.state.state === "RELEASED")
    .sort((a, b) => b.versionNo - a.versionNo)[0];
  const serve =
    pinned?.state.state === "SUPERSEDED" ? latestReleased : pinned?.state.state === "RELEASED" ? pinned : latestReleased;
  if (!serve) throw Object.assign(new Error("NOT_FOUND"), { code: "NOT_FOUND" });
  return { versionNo: serve.versionNo, kind: serve.kind };
}

/** Idempotent revoke: a share with revokedAt set must never serve content again. */
export function revokeShare(share: ReportShare, now: string): ReportShare {
  if (share.revokedAt) return share;
  return { ...share, revokedAt: now };
}
