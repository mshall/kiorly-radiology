// Imaging storage overview (G01 S09 R037 show quotas, R039 show cost per study). Read only. The quota and the rates are the centre's own configuration
// (`imaging_storage_quota`, `imaging_cost_rates`); nothing ships a default. Sizes come from the studies this product ingested; a study without a recorded
// size makes the used figure a LOWER BOUND, never a zero, and the cost figures unknown.
import { DomainError, costBreakdown, parseCostRates, parseQuota, quotaStatus, storageCommitmentText } from "@kiorly/radiology-domain";
import type { CostBreakdown, CostLine, ImagingCostRates, StorageQuota } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import type { Deps } from "./deps.ts";
import { getConfig } from "./setup.ts";

export function storageOverviewApi(d: Deps) {
  const { db } = d;
  async function imagingStorageOverview(p: Principal, q: { month?: string } = {}) {
    requirePermission(p, "radiology.finance.view");
    const month = q.month ?? d.now().slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new DomainError("DATE_INVALID", "month must be YYYY-MM");
    return db.tenant(p.orgId, async (c) => {
      const quotaRaw = await getConfig<unknown>(c, p.orgId, "imaging_storage_quota", null);
      const ratesRaw = await getConfig<unknown>(c, p.orgId, "imaging_cost_rates", null);
      const studies = (await c.query("select study_instance_uid, bytes from study_refs where org_id=$1 and reconciliation='MATCHED'", [p.orgId])).rows;
      const known = studies.filter((s) => s.bytes !== null), unknownCount = studies.length - known.length;
      const knownBytes = known.reduce((a, s) => a + Number(s.bytes), 0);
      const complete = unknownCount === 0;
      // studies reported in the month: distinct reports released in it (the audit entry written at release), management and reporting costs are per reported study
      const reported = Number((await c.query(`select count(distinct entity_id)::int n from audit_log where org_id=$1 and action='REPORT_RELEASED' and to_char(at at time zone 'UTC','YYYY-MM')=$2`, [p.orgId, month])).rows[0].n);

      let quota: StorageQuota | null = null;
      if (quotaRaw) quota = parseQuota(quotaRaw);
      const usage = { studies: studies.length, withRecordedSize: known.length, withoutRecordedSize: unknownCount, usedBytes: knownBytes, kind: complete ? "ACTUAL" : "LOWER_BOUND" } as const;
      const quotaView = quota ? { configured: true as const, ...quotaStatus(knownBytes, quota), kind: usage.kind, commitment: storageCommitmentText(quota) } : { configured: false as const, reason: "the centre has not set a finite storage quota" };

      let cost: { configured: boolean; reason?: string } & Partial<CostBreakdown> & { knownPartPerStudyMinor?: number | null; month?: string } = { configured: false, reason: "the centre has not set its imaging cost rates" };
      if (ratesRaw) {
        const rates: ImagingCostRates = parseCostRates(ratesRaw);
        // sizes drive the storage line only when every size is known; retrieval and egress volumes are not measured by this product, so those lines stay unknown
        const b = costBreakdown({ studies: known.map((s) => ({ studyId: s.study_instance_uid as string, branchId: "-", bytes: Number(s.bytes), tier: "HOT" as const })), reportedStudies: reported, retrievals: [], egressBytes: 0 }, rates);
        const unknownLine = (l: CostLine, why: string): CostLine => ({ ...l, valueMinor: null, kind: "UNKNOWN", formula: `${l.formula} (${why})` });
        const lines = b.lines.map((l) => l.category === "ARCHIVE_RETRIEVAL" || l.category === "EGRESS" ? unknownLine(l, "volume not measured by this product")
          : l.category === "STORAGE" && !complete ? unknownLine(l, `${unknownCount} study size(s) not recorded`) : l);
        const knownLines = lines.filter((l) => l.valueMinor !== null);
        const knownPartMinor = knownLines.reduce((a, l) => a + (l.valueMinor as number), 0);
        const totalMinor = knownLines.length === lines.length ? knownPartMinor : null;
        cost = { configured: true, month, lines, totalMinor, knownPartMinor, reportedStudies: reported,
          costPerStudyMinor: totalMinor !== null && reported > 0 ? Math.floor((2 * totalMinor + reported) / (2 * reported)) : null,
          knownPartPerStudyMinor: reported > 0 ? Math.floor((2 * knownPartMinor + reported) / (2 * reported)) : null };
      }
      return { generatedAt: d.now(), usage, quota: quotaView, cost };
    });
  }
  return { imagingStorageOverview };
}
export { DomainError };
