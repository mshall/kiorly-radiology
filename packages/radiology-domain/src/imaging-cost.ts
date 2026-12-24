import { DomainError } from "./errors.ts";

/**
 * Imaging storage cost model (G01 S09). Pure and read only: it never deletes, moves or prices anything by itself.
 * - Every rate, quota, tier age and spike threshold is a CONFIGURATION INPUT of the centre. There are no built-in prices and no built-in clinical or
 *   retention periods; a missing input makes the figure UNKNOWN (null), never zero.
 * - The six cost categories stay separate; a total exists only when every category is known.
 * - Protected data (legal hold, or retention not proven elapsed by a counsel-approved rule) is never a candidate for removal, whatever the cost.
 * - No quota can be unlimited: a finite number of bytes is required, so an open-ended quota can be neither configured nor promised.
 */
export const COST_CATEGORIES = ["MANAGEMENT", "REPORTING", "STORAGE", "ARCHIVE_RETRIEVAL", "EGRESS", "EXTERNAL_PACS"] as const;
export type CostCategory = (typeof COST_CATEGORIES)[number];
export const STORAGE_TIERS = ["HOT", "WARM", "ARCHIVE"] as const;
export type StorageTier = (typeof STORAGE_TIERS)[number];

const GIB = 1024 ** 3;
/** Rates in integer minor units. Per-GiB rates are per month for storage, per retrieval or transfer for the others. */
export interface ImagingCostRates {
  managementPerStudyMinor?: number;
  reportingPerStudyMinor?: number;
  storagePerGibMonthMinor?: Partial<Record<StorageTier, number>>;
  archiveRetrievalPerGibMinor?: number;
  egressPerGibMinor?: number;
  /** An approved existing external PACS charges per study stored there, or a flat monthly fee, or both. */
  externalPacsPerStudyMinor?: number;
  externalPacsMonthlyFlatMinor?: number;
}
export interface StudyUsage { studyId: string; branchId: string; bytes: number; tier: StorageTier; external?: boolean }
export interface PeriodUsage {
  studies: StudyUsage[];
  /** Studies reported in the period (management and reporting are per reported study). */
  reportedStudies: number;
  retrievals: { studyId: string; bytes: number; outcome: "OK" | "FAILED" }[];
  egressBytes: number;
}
export interface CostLine { category: CostCategory; valueMinor: number | null; kind: "ACTUAL" | "ESTIMATED" | "UNKNOWN"; formula: string }
export interface CostBreakdown {
  lines: CostLine[];
  /** Null unless every category is known: a missing input is never a zero. */
  totalMinor: number | null;
  knownPartMinor: number;
  /** Cost of one reported study; null when the total or the study count is not known. Rounded half up. */
  costPerStudyMinor: number | null;
  reportedStudies: number;
}

const isMinor = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
export function parseCostRates(value: unknown): ImagingCostRates {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new DomainError("COST_RATES", "cost rates are an object");
  const out: ImagingCostRates = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === "storagePerGibMonthMinor") {
      if (!v || typeof v !== "object" || Array.isArray(v)) throw new DomainError("COST_RATES", "storage rates map a tier to an amount");
      const t: Partial<Record<StorageTier, number>> = {};
      for (const [tier, amt] of Object.entries(v)) {
        if (!(STORAGE_TIERS as readonly string[]).includes(tier)) throw new DomainError("COST_RATES", `unknown storage tier ${tier}`);
        if (!isMinor(amt)) throw new DomainError("COST_RATES", "rates are whole minor units, zero or more");
        t[tier as StorageTier] = amt;
      }
      out.storagePerGibMonthMinor = t;
    } else if (["managementPerStudyMinor", "reportingPerStudyMinor", "archiveRetrievalPerGibMinor", "egressPerGibMinor", "externalPacsPerStudyMinor", "externalPacsMonthlyFlatMinor"].includes(k)) {
      if (!isMinor(v)) throw new DomainError("COST_RATES", "rates are whole minor units, zero or more");
      (out as Record<string, number>)[k] = v;
    } else throw new DomainError("COST_RATES", `unknown cost input ${k}`);
  }
  return out;
}

const ceilDiv = (a: number, b: number) => Math.ceil(a / b);
const halfUp = (a: number, b: number) => Math.floor((2 * a + b) / (2 * b));

/** Six separate cost lines for one month, from configured rates and measured usage. */
export function costBreakdown(usage: PeriodUsage, rates: ImagingCostRates): CostBreakdown {
  const own = usage.studies.filter((s) => !s.external);
  const ext = usage.studies.filter((s) => s.external);
  const line = (category: CostCategory, formula: string, value: number | null): CostLine => ({ category, formula, valueMinor: value, kind: value === null ? "UNKNOWN" : "ACTUAL" });
  let storage: number | null = 0;
  for (const tier of STORAGE_TIERS) {
    const bytes = own.filter((s) => s.tier === tier).reduce((a, s) => a + s.bytes, 0);
    if (bytes === 0) continue;
    const rate = rates.storagePerGibMonthMinor?.[tier];
    if (rate === undefined) { storage = null; break; }
    storage += ceilDiv(bytes * rate, GIB);
  }
  const okRetrieval = usage.retrievals.filter((r) => r.outcome === "OK").reduce((a, r) => a + r.bytes, 0);
  let external: number | null = ext.length === 0 && rates.externalPacsMonthlyFlatMinor === undefined ? 0 : null;
  if (ext.length > 0 || rates.externalPacsMonthlyFlatMinor !== undefined) {
    const perStudyKnown = ext.length === 0 || rates.externalPacsPerStudyMinor !== undefined;
    external = perStudyKnown ? ext.length * (rates.externalPacsPerStudyMinor ?? 0) + (rates.externalPacsMonthlyFlatMinor ?? 0) : null;
  }
  const lines: CostLine[] = [
    line("MANAGEMENT", "reportedStudies x managementPerStudyMinor", rates.managementPerStudyMinor === undefined ? null : usage.reportedStudies * rates.managementPerStudyMinor),
    line("REPORTING", "reportedStudies x reportingPerStudyMinor", rates.reportingPerStudyMinor === undefined ? null : usage.reportedStudies * rates.reportingPerStudyMinor),
    line("STORAGE", "sum over tiers of ceil(bytes x tier rate / GiB), own archive only", storage),
    line("ARCHIVE_RETRIEVAL", "successful retrievals only: ceil(bytes x rate / GiB); a failed retrieval is not charged", rates.archiveRetrievalPerGibMinor === undefined ? (okRetrieval === 0 ? 0 : null) : ceilDiv(okRetrieval * rates.archiveRetrievalPerGibMinor, GIB)),
    line("EGRESS", "ceil(egress bytes x rate / GiB)", rates.egressPerGibMinor === undefined ? (usage.egressBytes === 0 ? 0 : null) : ceilDiv(usage.egressBytes * rates.egressPerGibMinor, GIB)),
    line("EXTERNAL_PACS", "external studies x per-study rate + monthly flat fee", external),
  ];
  const known = lines.filter((l) => l.valueMinor !== null);
  const knownPartMinor = known.reduce((a, l) => a + (l.valueMinor as number), 0);
  const totalMinor = known.length === lines.length ? knownPartMinor : null;
  return { lines, totalMinor, knownPartMinor, costPerStudyMinor: totalMinor !== null && usage.reportedStudies > 0 ? halfUp(totalMinor, usage.reportedStudies) : null, reportedStudies: usage.reportedStudies };
}

// ---------------------------------------------------------------------------------------------------------------- retention and protection
export interface LegalHold { subjectRef?: string; studyId?: string; placedAt: string; releasedAt?: string }
/** A counsel-approved retention period; none ships. A study without an approved rule is protected, never "expired". */
export interface RetentionRule { id: string; retainDays: number; approvedBy: string }
export interface RetainedStudy { studyId: string; subjectRef: string; acquiredOn: string; tier: StorageTier; retentionRuleId?: string }
export type Protection = "LEGAL_HOLD" | "NO_APPROVED_RETENTION_RULE" | "RETENTION_RUNNING" | "RETENTION_ELAPSED_REVIEW_ONLY";
const dayMs = 86_400_000;
export function protectionOf(s: RetainedStudy, rules: RetentionRule[], holds: LegalHold[], today: string): Protection {
  if (holds.some((h) => !h.releasedAt && (h.studyId === s.studyId || h.subjectRef === s.subjectRef))) return "LEGAL_HOLD";
  const rule = rules.find((r) => r.id === s.retentionRuleId && r.approvedBy.trim() !== "" && Number.isSafeInteger(r.retainDays) && r.retainDays > 0);
  if (!rule) return "NO_APPROVED_RETENTION_RULE";
  return Date.parse(today) - Date.parse(s.acquiredOn) < rule.retainDays * dayMs ? "RETENTION_RUNNING" : "RETENTION_ELAPSED_REVIEW_ONLY";
}
/** Only an elapsed counsel-approved period without a hold reaches a human disposal review. This is a list, not a deletion. */
export const eligibleForDisposalReview = (s: RetainedStudy, rules: RetentionRule[], holds: LegalHold[], today: string): boolean => protectionOf(s, rules, holds, today) === "RETENTION_ELAPSED_REVIEW_ONLY";

// ---------------------------------------------------------------------------------------------------------------- lifecycle tiers
/** Tier ages are required configuration (no defaults). */
export interface LifecyclePolicy { warmAfterDays: number; archiveAfterDays: number }
export function parseLifecyclePolicy(v: unknown): LifecyclePolicy {
  const p = v as Partial<LifecyclePolicy> | null;
  if (!p || !Number.isSafeInteger(p.warmAfterDays) || !Number.isSafeInteger(p.archiveAfterDays) || (p.warmAfterDays as number) < 1 || (p.archiveAfterDays as number) <= (p.warmAfterDays as number)) throw new DomainError("LIFECYCLE_POLICY", "set warmAfterDays and a later archiveAfterDays (whole days)");
  return { warmAfterDays: p.warmAfterDays as number, archiveAfterDays: p.archiveAfterDays as number };
}
export interface TierMove { studyId: string; from: StorageTier; to: StorageTier }
/** Lifecycle only changes the tier; no action it returns can remove data. Studies on legal hold keep their tier. */
export function planLifecycle(studies: RetainedStudy[], policy: LifecyclePolicy, holds: LegalHold[], today: string): TierMove[] {
  const out: TierMove[] = [];
  for (const s of studies) {
    if (holds.some((h) => !h.releasedAt && (h.studyId === s.studyId || h.subjectRef === s.subjectRef))) continue;
    const age = Math.floor((Date.parse(today) - Date.parse(s.acquiredOn)) / dayMs);
    const to: StorageTier = age >= policy.archiveAfterDays ? "ARCHIVE" : age >= policy.warmAfterDays ? "WARM" : "HOT";
    if (STORAGE_TIERS.indexOf(to) > STORAGE_TIERS.indexOf(s.tier)) out.push({ studyId: s.studyId, from: s.tier, to });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------- quotas
/** A quota is always a finite number of bytes: an open-ended quota is not representable. */
export interface StorageQuota { quotaBytes: number; alertAtBps: number }
export function parseQuota(v: unknown): StorageQuota {
  const q = v as Partial<StorageQuota> | null;
  if (!q || typeof q !== "object") throw new DomainError("QUOTA", "a storage quota is required");
  if (!Number.isSafeInteger(q.quotaBytes) || (q.quotaBytes as number) <= 0) throw new DomainError("QUOTA_NOT_FINITE", "a quota is always a finite number of bytes; an open-ended quota cannot be configured");
  if (!Number.isSafeInteger(q.alertAtBps) || (q.alertAtBps as number) < 1 || (q.alertAtBps as number) >= 10_000) throw new DomainError("QUOTA", "alertAtBps is a whole number from 1 to 9999");
  return { quotaBytes: q.quotaBytes as number, alertAtBps: q.alertAtBps as number };
}
export interface QuotaStatus { state: "OK" | "ALERT" | "EXCEEDED"; usedBytes: number; quotaBytes: number; usedBps: number; remainingBytes: number; action: "NONE" | "REVIEW_TIERING_OR_EXPAND_QUOTA" }
/** Exceeding a quota asks a person to tier or expand; it never offers deleting protected data. */
export function quotaStatus(usedBytes: number, quota: StorageQuota): QuotaStatus {
  const usedBps = Math.floor((usedBytes * 10_000) / quota.quotaBytes);
  const state = usedBytes > quota.quotaBytes ? "EXCEEDED" : usedBps >= quota.alertAtBps ? "ALERT" : "OK";
  return { state, usedBytes, quotaBytes: quota.quotaBytes, usedBps, remainingBytes: Math.max(0, quota.quotaBytes - usedBytes), action: state === "OK" ? "NONE" : "REVIEW_TIERING_OR_EXPAND_QUOTA" };
}

// ---------------------------------------------------------------------------------------------------------------- guards
export type CostSavingAction = { kind: "TIER_MOVE"; studyId: string; to: StorageTier } | { kind: "DELETE"; studyId: string };
/** A saving that deletes a protected study (or any study not proven past an approved period) is refused outright. */
export function assertNoProtectedDeletion(actions: CostSavingAction[], studies: RetainedStudy[], rules: RetentionRule[], holds: LegalHold[], today: string): void {
  for (const a of actions) {
    if (a.kind !== "DELETE") continue;
    const s = studies.find((x) => x.studyId === a.studyId);
    if (!s || !eligibleForDisposalReview(s, rules, holds, today)) throw new DomainError("PROTECTED_DATA_NOT_DELETABLE_FOR_COST", "protected imaging data is never deleted to save cost");
  }
}
/** The only commitment text the product can generate: a finite figure only. */
export function storageCommitmentText(q: StorageQuota): string {
  return `Up to ${Math.floor(q.quotaBytes / GIB)} GiB of imaging storage is included; more can be added by agreement.`;
}

// ---------------------------------------------------------------------------------------------------------------- simulations
export interface BranchLoad { studiesPerDay: number; avgStudyBytes: number; days: number; tier: StorageTier; egressShareBps: number; retrievalsPerDay: number }
/** Deterministic projection for one high-volume branch (inputs are the centre's own assumptions; the result is an ESTIMATE, labelled). */
export function simulateBranch(load: BranchLoad, rates: ImagingCostRates, quota: StorageQuota) {
  const studies = load.studiesPerDay * load.days;
  const usage: PeriodUsage = {
    reportedStudies: studies,
    studies: Array.from({ length: studies }, (_, i) => ({ studyId: `sim-${i}`, branchId: "sim", bytes: load.avgStudyBytes, tier: load.tier })),
    retrievals: Array.from({ length: load.retrievalsPerDay * load.days }, (_, i) => ({ studyId: `sim-${i}`, bytes: load.avgStudyBytes, outcome: "OK" as const })),
    egressBytes: Math.floor((studies * load.avgStudyBytes * load.egressShareBps) / 10_000),
  };
  const cost = costBreakdown(usage, rates);
  return { kind: "ESTIMATED" as const, studies, usedBytes: studies * load.avgStudyBytes, quota: quotaStatus(studies * load.avgStudyBytes, quota), cost };
}
export interface SpikeFinding { category: CostCategory; baselineMinor: number; currentMinor: number; risePct: number }
/** A cost spike is a category whose month cost rose by more than the configured threshold (required, no default). Unknown figures are never flagged or hidden: they are listed separately. */
export function detectCostSpikes(baseline: CostBreakdown, current: CostBreakdown, thresholdBps: number): { spikes: SpikeFinding[]; unknown: CostCategory[] } {
  if (!Number.isSafeInteger(thresholdBps) || thresholdBps < 1) throw new DomainError("SPIKE_THRESHOLD", "the spike threshold is a configured whole number of basis points");
  const spikes: SpikeFinding[] = []; const unknown: CostCategory[] = [];
  for (const c of current.lines) {
    const b = baseline.lines.find((x) => x.category === c.category)!;
    if (b.valueMinor === null || c.valueMinor === null) { unknown.push(c.category); continue; }
    if (b.valueMinor === 0 ? c.valueMinor > 0 : (c.valueMinor - b.valueMinor) * 10_000 > b.valueMinor * thresholdBps) spikes.push({ category: c.category, baselineMinor: b.valueMinor, currentMinor: c.valueMinor, risePct: b.valueMinor === 0 ? 100 : Math.round(((c.valueMinor - b.valueMinor) * 100) / b.valueMinor) });
  }
  return { spikes, unknown };
}
