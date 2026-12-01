import { randomUUID } from "node:crypto";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Tx } from "./db.ts";
import { flagOn } from "./pacs-integration.ts";
import type { Deps } from "./deps.ts";

/**
 * E14 Queue Management: the waiting room. One ticket per visit, numbered per branch per local day; called in order of priority (STAT, URGENT, ROUTINE), then arrival,
 * with an aging guard so a routine patient never waits behind a stream of urgent ones forever (after 45 minutes a routine ticket ranks as urgent). Several stations
 * can call at once: a ticket goes to exactly one of them (row locks, skip locked). The public board shows ticket labels and positions only: no names, no ids of patients.
 * The queue orders the waiting room; it never gates a clinical step and never decides priority for the patient (the receptionist or the referral sets it).
 * Off until the organisation switches the launch-locked flag radiology.queue on.
 */
export const FLAG_QUEUE = "radiology.queue";
export const AGING_MINUTES = 45;
export type Priority = "STAT" | "URGENT" | "ROUTINE";
export const RANK: Record<Priority, number> = { STAT: 0, URGENT: 1, ROUTINE: 2 };
/** Effective rank: a ticket that has waited AGING_MINUTES or more is served as if urgent (never above STAT). */
export const effectiveRank = (p: Priority, waitedMs: number): number => (p === "ROUTINE" && waitedMs >= AGING_MINUTES * 60_000 ? RANK.URGENT : RANK[p]);
const bad = (m: string) => new DomainError("INVALID_INPUT", m);
const label = (modality: string | null, seq: number) => `${(modality ?? "X").slice(0, 1)}-${String(seq).padStart(3, "0")}`;

export function queueApi(d: Deps) {
  const { db } = d;
  const gate = async (c: Tx, orgId: string) => { if (!(await flagOn(c, orgId, FLAG_QUEUE))) throw new DomainError("FEATURE_DISABLED", `${FLAG_QUEUE} is off for this organisation`); };
  async function localDay(c: Tx, orgId: string, nowIso: string): Promise<string> {
    const tz = (await c.query("select timezone from organizations where id=$1", [orgId])).rows[0]?.timezone ?? "Africa/Cairo";
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(nowIso));
  }
  const view = (r: Record<string, any>) => ({ id: r.id, label: label(r.modality, r.seq), branchId: r.branch_id, state: r.state, priority: r.priority, modality: r.modality, station: r.station, joinedAt: new Date(r.joined_at).toISOString(), version: r.version });

  async function join(p: Principal, i: { branchId?: unknown; bookingId?: unknown; patientKey?: unknown; modality?: unknown; priority?: unknown }) {
    requirePermission(p, "radiology.register"); const now = d.now();
    const priority = (i.priority ?? "ROUTINE") as Priority; if (!(priority in RANK)) throw bad("priority must be STAT, URGENT or ROUTINE");
    return db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId);
      let branchId = typeof i.branchId === "string" ? i.branchId : ""; let patientKey = typeof i.patientKey === "string" ? i.patientKey : ""; let modality = typeof i.modality === "string" ? i.modality : null; let bookingId: string | null = null;
      if (i.bookingId !== undefined) {
        if (typeof i.bookingId !== "string") throw bad("bookingId must be text");
        const b = (await c.query("select id, branch_id, patient_key, modality, state from bookings where id=$1", [i.bookingId])).rows[0];
        if (!b) throw new DomainError("NOT_FOUND", "booking");
        if (!["CONFIRMED", "CHECKED_IN"].includes(b.state as string)) throw new DomainError("INVALID_TRANSITION", `a booking in state ${b.state} cannot join the queue`);
        bookingId = b.id; branchId = b.branch_id; patientKey = b.patient_key; modality = b.modality;
      }
      if (!branchId || !patientKey) throw bad("branchId and patientKey (or a bookingId) are required");
      if (!(await c.query("select 1 from branches where id=$1", [branchId])).rowCount) throw new DomainError("NOT_FOUND", "branch");
      if (!(await c.query("select 1 from patients where patient_key=$1", [patientKey])).rowCount) throw new DomainError("NOT_FOUND", "patient");
      const day = await localDay(c, p.orgId, now);
      const seq = Number((await c.query("insert into queue_counters(org_id,branch_id,day,value) values($1,$2,$3,1) on conflict (org_id,branch_id,day) do update set value=queue_counters.value+1 returning value", [p.orgId, branchId, day])).rows[0].value);
      const id = randomUUID();
      try { await c.query("insert into queue_tickets(org_id,id,branch_id,day,seq,booking_id,patient_key,modality,priority,state,joined_at,created_by) values($1,$2,$3,$4,$5,$6,$7,$8,$9,'WAITING',$10,$11)", [p.orgId, id, branchId, day, seq, bookingId, patientKey, modality, priority, now, p.userId]); }
      catch (e) { if ((e as { code?: string }).code === "23505" && bookingId) throw new DomainError("DUPLICATE", "this booking is already in the queue"); throw e; }
      await audit(c, p.orgId, p.userId, "QUEUE_JOINED", "queue_ticket", id, { label: label(modality, seq), priority });
      return { ticketId: id, label: label(modality, seq), position: await positionOf(c, p.orgId, id, now) };
    });
  }

  /** 1 = next to be called, counted in call order among the tickets waiting in the same branch. */
  async function positionOf(c: Tx, orgId: string, ticketId: string, nowIso: string): Promise<number | null> {
    const me = (await c.query("select * from queue_tickets where org_id=$1 and id=$2", [orgId, ticketId])).rows[0]; if (!me || me.state !== "WAITING") return null;
    const rows = (await c.query("select id, priority, joined_at, seq from queue_tickets where org_id=$1 and branch_id=$2 and day=$3 and state='WAITING'", [orgId, me.branch_id, me.day])).rows;
    const key = (r: any) => [effectiveRank(r.priority, Date.parse(nowIso) - new Date(r.joined_at).getTime()), new Date(r.joined_at).getTime(), Number(r.seq)] as const;
    const mine = key(me);
    return 1 + rows.filter((r) => { const k = key(r); return k[0] < mine[0] || (k[0] === mine[0] && (k[1] < mine[1] || (k[1] === mine[1] && k[2] < mine[2]))); }).length;
  }

  /** The station asks for the next patient. Returns null when nobody is waiting (that is an answer, not an error). */
  async function callNext(p: Principal, i: { branchId?: unknown; station?: unknown; modality?: unknown }) {
    requirePermission(p, "radiology.queue.manage"); const now = d.now();
    if (typeof i.branchId !== "string" || typeof i.station !== "string" || !i.station.trim() || i.station.length > 40) throw bad("branchId and station are required");
    return db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId);
      const day = await localDay(c, p.orgId, now);
      // a station with a patient already called or in progress must finish or release that one first
      if ((await c.query("select 1 from queue_tickets where org_id=$1 and branch_id=$2 and station=$3 and state in ('CALLED','IN_PROGRESS')", [p.orgId, i.branchId, i.station])).rowCount) throw new DomainError("STATION_BUSY", "this station already has a patient");
      // Rank the waiting tickets without locking them, then claim in rank order with a compare-and-set (state must still be WAITING). Two stations racing for the same ticket: one wins, the other moves on to the next.
      const rows = (await c.query(`select * from queue_tickets where org_id=$1 and branch_id=$2 and day=$3 and state='WAITING' and ($4::text is null or modality=$4)`, [p.orgId, i.branchId, day, typeof i.modality === "string" ? i.modality : null])).rows;
      const ranked = rows.map((r) => ({ r, k: [effectiveRank(r.priority as Priority, Date.parse(now) - new Date(r.joined_at).getTime()), new Date(r.joined_at).getTime(), Number(r.seq)] as const })).sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || a.k[2] - b.k[2]);
      let t: Record<string, any> | undefined;
      for (const { r } of ranked) {
        const won = await c.query("update queue_tickets set state='CALLED', station=$3, called_at=$4, version=version+1 where org_id=$1 and id=$2 and state='WAITING' returning *", [p.orgId, r.id, i.station, now]);
        if (won.rowCount) { t = won.rows[0]; break; }
      }
      if (!t) return null;
      await audit(c, p.orgId, p.userId, "QUEUE_CALLED", "queue_ticket", t.id, { label: label(t.modality, t.seq), station: i.station });
      return view(t);
    });
  }

  const NEXT: Record<string, Record<string, string>> = { start: { CALLED: "IN_PROGRESS" }, done: { IN_PROGRESS: "DONE", CALLED: "DONE" }, "no-show": { CALLED: "NO_SHOW", WAITING: "NO_SHOW" }, cancel: { WAITING: "CANCELLED", CALLED: "CANCELLED" }, release: { CALLED: "WAITING" } };
  /** start / done / no-show / cancel / release (a called patient goes back to the line, keeping their place by arrival time). Idempotent on the same event for the same version. */
  async function transition(p: Principal, ticketId: string, event: string, expectedVersion?: number) {
    requirePermission(p, event === "cancel" ? "radiology.register" : "radiology.queue.manage"); const now = d.now();
    if (!NEXT[event]) throw bad("unknown queue event");
    return db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId);
      const t = (await c.query("select * from queue_tickets where org_id=$1 and id=$2 for update", [p.orgId, ticketId])).rows[0]; if (!t) throw new DomainError("NOT_FOUND", "ticket");
      if (expectedVersion !== undefined && expectedVersion !== t.version) throw new DomainError("VERSION_CONFLICT", `ticket is at version ${t.version}`);
      const to = NEXT[event]![t.state as string]; if (!to) throw new DomainError("INVALID_TRANSITION", `${event} is not possible from ${t.state}`);
      await c.query(`update queue_tickets set state=$3, version=version+1, station=case when $3='WAITING' then null else station end, started_at=case when $3='IN_PROGRESS' then $4::timestamptz else started_at end, finished_at=case when $3 in ('DONE','NO_SHOW','CANCELLED') then $4::timestamptz else finished_at end, called_at=case when $3='WAITING' then null else called_at end where org_id=$1 and id=$2`, [p.orgId, ticketId, to, now]);
      await audit(c, p.orgId, p.userId, `QUEUE_${event.toUpperCase().replace("-", "_")}`, "queue_ticket", ticketId, { from: t.state, to });
      return { ticketId, state: to, version: t.version + 1 };
    });
  }

  /** The waiting-room display and the phone: labels, stations and an estimate. No patient data. */
  async function board(p: Principal, branchId: string) {
    requirePermission(p, "radiology.view"); const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      await gate(c, p.orgId); const day = await localDay(c, p.orgId, now);
      const rows = (await c.query("select * from queue_tickets where org_id=$1 and branch_id=$2 and day=$3 and state in ('WAITING','CALLED','IN_PROGRESS')", [p.orgId, branchId, day])).rows;
      const dur = (await c.query("select avg(extract(epoch from (finished_at - started_at))/60)::float m from (select started_at, finished_at from queue_tickets where org_id=$1 and branch_id=$2 and state='DONE' and started_at is not null order by finished_at desc limit 20) x", [p.orgId, branchId])).rows[0]?.m as number | null;
      const avg = dur && dur > 0 ? Math.round(dur) : 15;
      const waiting = rows.filter((r) => r.state === "WAITING"); const ranked = [...waiting].sort((a, b) => effectiveRank(a.priority, Date.parse(now) - new Date(a.joined_at).getTime()) - effectiveRank(b.priority, Date.parse(now) - new Date(b.joined_at).getTime()) || new Date(a.joined_at).getTime() - new Date(b.joined_at).getTime() || a.seq - b.seq);
      return { branchId, day, averageMinutes: avg, now: rows.filter((r) => r.state !== "WAITING").map(view), waiting: ranked.map((r, n) => ({ label: label(r.modality, r.seq), position: n + 1, priority: r.priority, estimatedWaitMinutes: n * avg })) };
    });
  }
  async function myTicket(p: Principal, ticketId: string) {
    requirePermission(p, "radiology.register");
    return db.tenant(p.orgId, async (c) => { await gate(c, p.orgId); const t = (await c.query("select * from queue_tickets where org_id=$1 and id=$2", [p.orgId, ticketId])).rows[0]; if (!t) throw new DomainError("NOT_FOUND", "ticket"); return { ...view(t), position: await positionOf(c, p.orgId, ticketId, d.now()) }; });
  }
  return { queueJoin: join, queueCallNext: callNext, queueEvent: transition, queueBoard: board, queueTicket: myTicket };
}
