import type { Op, Rec } from "./core.ts";

/** Read-only lists for the sterilization workspace, the audit trail and the integration health panel. */
export function listsApi(op: Op) {
  const cycles = op({ name: "list-sterilizer-cycles", perm: ["dental.sterilization.manage", "dental.view"] }, async (x) => ({
    cycles: (await x.c.query("select id, sterilizer_id, cycle_number, cycle, decision, reasons, recalled, created_at from sterilizer_cycles where org_id=$1 order by created_at desc limit 100", [x.orgId])).rows.map((r) => ({ id: r.id, sterilizerId: r.sterilizer_id, cycleNumber: r.cycle_number, program: r.cycle.program, decision: r.decision, status: r.recalled ? "RECALLED" : r.decision, reasons: r.reasons, biologicalIndicator: r.cycle.biologicalIndicator, chemicalIndicator: r.cycle.chemicalIndicator, at: (r.created_at as Date).toISOString() })) }));
  const packs = op({ name: "list-packs", perm: ["dental.sterilization.manage", "dental.assist", "dental.view"] }, async (x) => ({
    packs: (await x.c.query("select p.id, p.pack, c.recalled, c.decision from instrument_packs p join sterilizer_cycles c on c.org_id=p.org_id and c.id=p.cycle_id where p.org_id=$1 order by p.created_at desc limit 200", [x.orgId])).rows.map((r: Rec) => ({ id: r.id, label: r.pack.label, cycleId: r.pack.cycleId, packedAt: r.pack.packedAt, expiresAt: r.pack.expiresAt, used: !!r.pack.usedFor, recalled: r.recalled, decision: r.decision })) }));
  /** Operational health for the organisation admin: undelivered events, dead letters, reminder failures. Counts only. */
  const health = op({ name: "integration-health", perm: ["dental.admin"] }, async (x) => {
    const n = async (sql: string) => Number((await x.c.query(sql, [x.orgId])).rows[0].n);
    return { outbox: { pending: await n("select count(*) n from outbox where org_id=$1 and status='PENDING'"), dead: await n("select count(*) n from outbox where org_id=$1 and status='DEAD'"), localOnly: await n("select count(*) n from outbox where org_id=$1 and last_error='LOCAL_ONLY'") },
      reminders: { pending: await n("select count(*) n from reminders where org_id=$1 and state='PENDING'"), failed: await n("select count(*) n from reminders where org_id=$1 and state='FAILED'"), skippedNoOptIn: await n("select count(*) n from reminders where org_id=$1 and reason='NO_OPT_IN'") },
      imaging: { pendingReferral: await n("select count(*) n from imaging_requests where org_id=$1 and state='PENDING_REFERRAL'") }, mode: x.mode.verticalAvailable ? "available" : "unavailable" };
  });
  return { cycleList: cycles, packList: packs, health };
}
