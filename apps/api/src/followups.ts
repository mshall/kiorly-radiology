import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Deps } from "./deps.ts";

/**
 * R02 / R12: follow-ups created from coded assessments (only where the centre has an approved rule). The worklist shows what is due or overdue;
 * a follow-up is closed with an outcome (booked, done, declined, not needed, lost to follow-up) and a reason. Ids, codes and dates only.
 */
const OUTCOMES = ["BOOKED", "DONE", "DECLINED", "NOT_NEEDED", "LOST_TO_FOLLOW_UP"] as const;
const view = (r: Record<string, any>, today: string) => ({ id: r.id, reportId: r.report_id, examId: r.exam_id, patientKey: r.patient_key, scheme: r.scheme, category: r.category, action: r.action,
  intervalMonths: r.interval_months, modality: r.modality, dueOn: r.due_on ? new Date(r.due_on).toLocaleDateString("en-CA") : null, status: r.status, ruleApprovedBy: r.rule_approved_by,
  overdue: r.status === "OPEN" && !!r.due_on && new Date(r.due_on).toLocaleDateString("en-CA") < today, outcomeReason: r.outcome_reason });
export function followupsApi(d: Deps) {
  const { db } = d;
  async function listFollowups(p: Principal, q: { status?: string; dueBefore?: string; scheme?: string } = {}) {
    requirePermission(p, "radiology.view"); const today = d.now().slice(0, 10);
    if (q.dueBefore !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(q.dueBefore)) throw new DomainError("INVALID_INPUT", "dueBefore must be YYYY-MM-DD");
    return db.tenant(p.orgId, async (c) => ({ followups: (await c.query("select * from report_followups where org_id=$1 and ($2::text is null or status=$2) and ($3::date is null or due_on <= $3) and ($4::text is null or scheme=$4) order by due_on nulls last, created_at limit 500",
      [p.orgId, q.status ?? null, q.dueBefore ?? null, q.scheme ?? null])).rows.map((r) => view(r, today)) }));
  }
  async function closeFollowup(p: Principal, id: string, i: { outcome?: unknown; reason?: unknown }) {
    requirePermission(p, "radiology.register");
    if (!OUTCOMES.includes(i.outcome as never)) throw new DomainError("INVALID_INPUT", `outcome must be one of ${OUTCOMES.join(", ")}`);
    if (i.outcome !== "BOOKED" && i.outcome !== "DONE" && (typeof i.reason !== "string" || i.reason.trim().length < 3)) throw new DomainError("REASON_REQUIRED", "a reason is required");
    return db.tenant(p.orgId, async (c) => {
      const r = (await c.query("select * from report_followups where org_id=$1 and id=$2 for update", [p.orgId, id])).rows[0]; if (!r) throw new DomainError("NOT_FOUND", "follow-up");
      if (!["OPEN", "BOOKED"].includes(r.status) || (r.status === "BOOKED" && i.outcome === "BOOKED")) throw new DomainError("INVALID_TRANSITION", `a ${r.status} follow-up is closed already`);
      const u = (await c.query("update report_followups set status=$3, outcome_reason=$4, closed_by=$5, closed_at=now() where org_id=$1 and id=$2 returning *", [p.orgId, id, i.outcome, typeof i.reason === "string" ? i.reason.trim() : null, p.userId])).rows[0]!;
      await audit(c, p.orgId, p.userId, "FOLLOWUP_CLOSED", "followup", id, { outcome: i.outcome });
      return view(u, d.now().slice(0, 10));
    });
  }
  return { listFollowups, closeFollowup };
}
