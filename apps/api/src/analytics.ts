import { computeKpis, toCsv, KPI_DEFINITIONS } from "@kiorly/vertical-framework";
import type { Capacity, VisitFact } from "@kiorly/vertical-framework";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import type { Deps } from "./deps.ts";
import { featureOn } from "./pacs-integration.ts";
import { getConfig } from "./setup.ts";

/**
 * S09 management analytics and R10 turnaround and productivity (wave 2 wc-radiology), on the shared KVF `reporting` definitions: every KPI carries its
 * numerator and denominator; a zero denominator is "no data", never 0%. Utilisation needs the centre's opening minutes per machine and day (config
 * `capacity`); without it utilisation is no data. Turnaround: acquisition (exam created) to the first signature, by modality and priority, against the
 * centre's targets (config `tat_targets`, minutes per STAT / URGENT / ROUTINE), with the open exams past target (accession only, no patient data).
 * Behind radiology.analytics (ON by default; the existing overview KPIs stay as they were).
 */
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const BOOKING_STATE: Record<string, VisitFact["state"]> = { COMPLETED: "COMPLETED", NO_SHOW: "NO_SHOW", CANCELLED: "CANCELLED", REJECTED: "CANCELLED", RESCHEDULED: "CANCELLED" };
const range = (from: string, to: string) => { if (!DAY.test(from) || !DAY.test(to) || from > to) throw new DomainError("DATE_INVALID", "from and to must be YYYY-MM-DD, from not after to"); return [`${from}T00:00:00Z`, `${to}T23:59:59.999Z`] as const; };
const days = (from: string, to: string) => { const out: string[] = []; for (let t = Date.parse(`${from}T12:00:00Z`); t <= Date.parse(`${to}T12:00:00Z`) && out.length < 400; t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10)); return out; };

export function analyticsApi(d: Deps) {
  const { db } = d;
  async function gate(p: Principal) {
    requirePermission(p, "radiology.admin");
    await db.tenant(p.orgId, async (c) => { if (!(await featureOn(c, p.orgId, "radiology.analytics"))) throw new DomainError("FEATURE_DISABLED", "radiology.analytics is off for this organisation"); });
  }
  async function facts(p: Principal, from: string, to: string): Promise<{ facts: VisitFact[]; capacity: Capacity[] }> {
    const [a, b] = range(from, to);
    return db.tenant(p.orgId, async (c) => {
      const rows = (await c.query(`select b.id, b.branch_id, b.state, b.starts_at, b.ends_at, s.equipment_id,
          (select r.assignee from exams e join reports r on r.exam_id=e.id where e.booking_id=b.id limit 1) radiologist,
          (select coalesce(sum(ci.amount_minor) filter (where ci.status<>'VOIDED'),0) from charge_items ci where ci.booking_id=b.id) charged,
          (select coalesce(p.paid_minor - p.refunded_minor,0) from payments p where p.booking_id=b.id) collected,
          (select extract(epoch from (q.called_at - q.joined_at))/60 from queue_tickets q where q.booking_id=b.id and q.called_at is not null limit 1) wait
        from bookings b left join equipment_slots s on s.booking_id=b.id
        where b.starts_at between $1 and $2`, [a, b])).rows;
      const tz = (await c.query("select timezone from organizations where id=$1", [p.orgId])).rows[0]?.timezone ?? "Africa/Cairo";
      const local = (iso: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(iso);
      const factsOut: VisitFact[] = rows.filter((r) => r.starts_at).map((r) => ({ branchRef: r.branch_id, ...(r.radiologist ? { providerRef: r.radiologist } : {}), ...(r.equipment_id ? { resourceRef: r.equipment_id } : {}), day: local(new Date(r.starts_at)),
        state: BOOKING_STATE[r.state] ?? "BOOKED", bookedMinutes: r.ends_at ? Math.round((Date.parse(r.ends_at) - Date.parse(r.starts_at)) / 60_000) : 0, chargedMinor: Number(r.charged ?? 0), collectedMinor: Number(r.collected ?? 0),
        ...(r.wait !== null && r.wait !== undefined ? { waitMinutes: Math.round(Number(r.wait)) } : {}) }));
      const cap = await getConfig<{ minutesPerEquipmentPerDay?: number }>(c, p.orgId, "capacity", {});
      const capacity: Capacity[] = [];
      if (cap.minutesPerEquipmentPerDay) {
        const eq = (await c.query("select id, branch_id from equipment where status='IN_SERVICE'")).rows;
        for (const e of eq) for (const dd of days(from, to)) capacity.push({ branchRef: e.branch_id, resourceRef: e.id, day: dd, openMinutes: cap.minutesPerEquipmentPerDay });
      }
      return { facts: factsOut, capacity };
    });
  }
  async function analyticsKpis(p: Principal, q: { from: string; to: string; by?: string }) {
    await gate(p);
    const by = (q.by ?? "all") as "all" | "branchRef" | "providerRef" | "resourceRef" | "day";
    if (!["all", "branchRef", "providerRef", "resourceRef", "day"].includes(by)) throw new DomainError("INVALID_INPUT", "by must be all, branchRef, providerRef, resourceRef or day");
    const f = await facts(p, q.from, q.to);
    return { from: q.from, to: q.to, by, definitions: KPI_DEFINITIONS, kpis: computeKpis(f.facts, f.capacity, by), capacityConfigured: f.capacity.length > 0 };
  }
  async function analyticsCsv(p: Principal, q: { from: string; to: string; by?: string }) {
    const r = await analyticsKpis(p, q);
    return toCsv(["kpi", "group", "numerator", "denominator", "value"], r.kpis.map((k) => [k.id, k.group, k.numerator, k.denominator, k.value]));
  }
  /** R10: report turnaround by modality and priority against the centre's targets, open exams past target, and signatures per radiologist. */
  async function turnaround(p: Principal, q: { from: string; to: string }) {
    await gate(p); const [a, b] = range(q.from, q.to); const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const targets = await getConfig<Partial<Record<"STAT" | "URGENT" | "ROUTINE", number>>>(c, p.orgId, "tat_targets", {});
      // the exam's own history (application clock, the same one that stamps the signature) gives the start; the row's insert time is the database's clock
      const rows = (await c.query(`select * from (select e.id, e.accession, e.modality, coalesce((select min((h->>'at')::timestamptz) from jsonb_array_elements(e.history) h where h ? 'at'), e.created_at) created_at,
          coalesce(rf.record->>'priority','ROUTINE') priority, r.assignee,
          (select min((v.data->'seal'->>'signedAt')::timestamptz) from report_versions v where v.report_id=r.id and v.data->'seal'->>'signedAt' is not null) signed_at
        from exams e left join reports r on r.exam_id=e.id left join referrals rf on rf.id=e.referral_id) x where x.created_at between $1 and $2`, [a, b])).rows;
      const groups = new Map<string, { modality: string; priority: string; minutes: number[]; target: number | null; overTarget: number }>();
      const open: { accession: string; modality: string; priority: string; ageMinutes: number; targetMinutes: number }[] = [];
      const perRad = new Map<string, number>();
      for (const r of rows) {
        const pr = ["STAT", "URGENT", "ROUTINE"].includes(r.priority) ? r.priority : "ROUTINE"; const target = targets[pr as "STAT"] ?? null;
        const k = `${r.modality}|${pr}`; if (!groups.has(k)) groups.set(k, { modality: r.modality, priority: pr, minutes: [], target, overTarget: 0 });
        const g = groups.get(k)!;
        if (r.signed_at) { const m = Math.round((Date.parse(r.signed_at) - Date.parse(r.created_at)) / 60_000); g.minutes.push(m); if (target !== null && m > target) g.overTarget++; if (r.assignee) perRad.set(r.assignee, (perRad.get(r.assignee) ?? 0) + 1); }
        else { const age = Math.round((Date.parse(now) - Date.parse(r.created_at)) / 60_000); if (target !== null && age > target) open.push({ accession: r.accession, modality: r.modality, priority: pr, ageMinutes: age, targetMinutes: target }); }
      }
      const pct = (xs: number[], q2: number) => { if (!xs.length) return null; const s = [...xs].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q2 * (s.length - 1)))]; };
      return {
        from: q.from, to: q.to, targetsConfigured: Object.keys(targets).length > 0,
        byModalityPriority: [...groups.values()].map((g) => ({ modality: g.modality, priority: g.priority, signed: g.minutes.length, medianMinutes: pct(g.minutes, 0.5), p90Minutes: pct(g.minutes, 0.9), targetMinutes: g.target, overTarget: g.overTarget, overTargetRate: g.target !== null && g.minutes.length ? Math.round((g.overTarget / g.minutes.length) * 1000) / 1000 : null })),
        openPastTarget: open.sort((x, y) => y.ageMinutes - x.ageMinutes).slice(0, 200),
        signaturesByRadiologist: [...perRad.entries()].map(([radiologist, signed]) => ({ radiologist, signed })).sort((x, y) => y.signed - x.signed),
      };
    });
  }
  return { analyticsKpis, analyticsCsv, turnaround };
}
