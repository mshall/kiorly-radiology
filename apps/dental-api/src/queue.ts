import { randomUUID } from "node:crypto";
import { DomainError } from "@kiorly/vertical-framework";
import { bad, ident, oneOf } from "./core.ts";
import type { Ctx, Op } from "./core.ts";
import { audit } from "./db.ts";

/**
 * E14 Queue Management for the dental waiting room. One ticket per visit, numbered per clinic per local day (Africa/Cairo: dental is Egypt-only for now); called in order of
 * priority (EMERGENCY, URGENT, ROUTINE) then arrival, with an aging guard (a routine ticket that has waited 45 minutes ranks as urgent). Several chairs can call at once; a ticket goes
 * to exactly one of them (compare-and-set). The board shows ticket labels and positions only. The queue orders the waiting room; it never gates a clinical step.
 * Off until the organisation switches dental.queue on (launch-locked).
 */
export const FLAG_QUEUE = "dental.queue";
export const AGING_MINUTES = 45;
export type Priority = "EMERGENCY" | "URGENT" | "ROUTINE";
export const PRIORITIES: readonly Priority[] = ["EMERGENCY", "URGENT", "ROUTINE"];
export const RANK: Record<Priority, number> = { EMERGENCY: 0, URGENT: 1, ROUTINE: 2 };
export const effectiveRank = (p: Priority, waitedMs: number): number => (p === "ROUTINE" && waitedMs >= AGING_MINUTES * 60_000 ? RANK.URGENT : RANK[p]);
const TZ = "Africa/Cairo";
const localDay = (nowIso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(nowIso));
const label = (seq: number) => `D-${String(seq).padStart(3, "0")}`;
const gate = (x: Ctx) => { if (!x.flags.has(FLAG_QUEUE)) throw new DomainError("FEATURE_DISABLED", `${FLAG_QUEUE} is off for this organisation`); };
const view = (r: Record<string, any>) => ({ id: r.id, label: label(r.seq), state: r.state, priority: r.priority, station: r.station, joinedAt: new Date(r.joined_at).toISOString(), version: r.version });
const rankKey = (r: Record<string, any>, nowIso: string) => [effectiveRank(r.priority as Priority, Date.parse(nowIso) - new Date(r.joined_at).getTime()), new Date(r.joined_at).getTime(), Number(r.seq)] as const;
const byRank = (nowIso: string) => (a: Record<string, any>, b: Record<string, any>) => { const x = rankKey(a, nowIso), y = rankKey(b, nowIso); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };

export function queueApi(op: Op) {
  const FRONT = ["dental.front_desk", "dental.admin"]; const CALL = ["dental.queue.manage", "dental.admin"];
  async function position(x: Ctx, t: Record<string, any>): Promise<number | null> {
    if (t.state !== "WAITING") return null;
    const rows = (await x.c.query("select * from queue_tickets where org_id=$1 and day=$2 and state='WAITING'", [x.orgId, t.day])).rows;
    return rows.sort(byRank(x.now)).findIndex((r) => r.id === t.id) + 1;
  }
  const join = op({ name: "queue-join", perm: FRONT, write: true, entity: "queue-ticket" }, async (x, i: Record<string, any>) => {
    gate(x); const priority = i.priority === undefined ? "ROUTINE" : oneOf(i.priority, "priority", PRIORITIES);
    let patientRef = ""; let appointmentId: string | null = null;
    if (i.appointmentId !== undefined) {
      const a = (await x.c.query("select id, patient_ref, state from appointments where org_id=$1 and id=$2", [x.orgId, ident(i.appointmentId, "appointmentId")])).rows[0];
      if (!a) throw new DomainError("NOT_FOUND", "appointment");
      if (!["BOOKED", "CONFIRMED", "CHECKED_IN"].includes(a.state as string)) throw new DomainError("INVALID_TRANSITION", `an appointment in state ${a.state} cannot join the queue`);
      appointmentId = a.id; patientRef = a.patient_ref;
    } else patientRef = ident(i.patientRef, "patientRef");
    if (!(await x.c.query("select 1 from patients where org_id=$1 and patient_ref=$2", [x.orgId, patientRef])).rowCount) throw new DomainError("NOT_FOUND", `patient ${patientRef}`);
    const day = localDay(x.now);
    const seq = Number((await x.c.query("insert into queue_counters(org_id,day,value) values($1,$2,1) on conflict (org_id,day) do update set value=queue_counters.value+1 returning value", [x.orgId, day])).rows[0].value);
    const id = randomUUID();
    try { await x.c.query("insert into queue_tickets(org_id,id,day,seq,appointment_id,patient_ref,priority,state,joined_at,created_by) values($1,$2,$3,$4,$5,$6,$7,'WAITING',$8,$9)", [x.orgId, id, day, seq, appointmentId, patientRef, priority, x.now, x.p.userId]); }
    catch (e) { if ((e as { code?: string }).code === "23505" || (e as Error).message?.includes("already")) throw new DomainError("DUPLICATE", "this appointment is already in the queue"); throw e; }
    const t = (await x.c.query("select * from queue_tickets where org_id=$1 and id=$2", [x.orgId, id])).rows[0];
    return { id, ticketId: id, label: label(seq), position: await position(x, t) };
  });
  const callNext = op({ name: "queue-call-next", perm: CALL, write: true, entity: "queue-ticket" }, async (x, i: Record<string, any>) => {
    gate(x); const station = ident(i.station, "station"); const day = localDay(x.now);
    if ((await x.c.query("select 1 from queue_tickets where org_id=$1 and station=$2 and state in ('CALLED','IN_PROGRESS')", [x.orgId, station])).rowCount) throw new DomainError("STATION_BUSY", "this chair already has a patient");
    const rows = (await x.c.query("select * from queue_tickets where org_id=$1 and day=$2 and state='WAITING'", [x.orgId, day])).rows.sort(byRank(x.now));
    for (const r of rows) {
      const won = await x.c.query("update queue_tickets set state='CALLED', station=$3, called_at=$4, version=version+1 where org_id=$1 and id=$2 and state='WAITING' returning *", [x.orgId, r.id, station, x.now]);
      if (won.rowCount) { await audit(x.c, x.orgId, x.p.userId, "QUEUE_CALLED", "queue-ticket", r.id as string, { label: label(r.seq), station }); return { ...view(won.rows[0]), called: true }; }
    }
    return { called: false };
  });
  const NEXT: Record<string, Record<string, string>> = { start: { CALLED: "IN_PROGRESS" }, done: { IN_PROGRESS: "DONE", CALLED: "DONE" }, "no-show": { CALLED: "NO_SHOW", WAITING: "NO_SHOW" }, cancel: { WAITING: "CANCELLED", CALLED: "CANCELLED" }, release: { CALLED: "WAITING" } };
  const event = op({ name: "queue-event", perm: [...CALL, ...FRONT], write: true, entity: "queue-ticket" }, async (x, i: Record<string, any>) => {
    gate(x); const ev = oneOf(i.event, "event", Object.keys(NEXT) as string[]); const id = ident(i.ticketId, "ticketId");
    if (ev === "cancel" && !FRONT.some((q) => x.p.permissions.includes(q))) throw new DomainError("FORBIDDEN", "cancelling needs the front desk");
    if (ev !== "cancel" && !CALL.some((q) => x.p.permissions.includes(q))) throw new DomainError("FORBIDDEN", "this needs queue.manage");
    const t = (await x.c.query("select * from queue_tickets where org_id=$1 and id=$2 for update", [x.orgId, id])).rows[0]; if (!t) throw new DomainError("NOT_FOUND", "ticket");
    if (i.expectedVersion !== undefined && i.expectedVersion !== t.version) throw new DomainError("VERSION_CONFLICT", `ticket is at version ${t.version}`);
    const to = NEXT[ev]![t.state as string]; if (!to) throw new DomainError("INVALID_TRANSITION", `${ev} is not possible from ${t.state}`);
    await x.c.query(`update queue_tickets set state=$3, version=version+1, station=case when $3='WAITING' then null else station end, started_at=case when $3='IN_PROGRESS' then $4::timestamptz else started_at end, finished_at=case when $3 in ('DONE','NO_SHOW','CANCELLED') then $4::timestamptz else finished_at end, called_at=case when $3='WAITING' then null else called_at end where org_id=$1 and id=$2`, [x.orgId, id, to, x.now]);
    return { id, ticketId: id, state: to, version: t.version + 1 };
  });
  const board = op({ name: "queue-board", perm: ["dental.view"] }, async (x) => {
    gate(x); const day = localDay(x.now);
    const rows = (await x.c.query("select * from queue_tickets where org_id=$1 and day=$2 and state in ('WAITING','CALLED','IN_PROGRESS')", [x.orgId, day])).rows;
    const dur = (await x.c.query("select avg(extract(epoch from (finished_at - started_at))/60)::float m from (select started_at, finished_at from queue_tickets where org_id=$1 and state='DONE' and started_at is not null order by finished_at desc limit 20) q", [x.orgId])).rows[0]?.m as number | null;
    const avg = dur && dur > 0 ? Math.round(dur) : 20;
    const waiting = rows.filter((r) => r.state === "WAITING").sort(byRank(x.now));
    return { day, averageMinutes: avg, now: rows.filter((r) => r.state !== "WAITING").map(view), waiting: waiting.map((r, n) => ({ label: label(r.seq), position: n + 1, priority: r.priority, estimatedWaitMinutes: n * avg })) };
  });
  const ticket = op({ name: "queue-ticket", perm: ["dental.view"] }, async (x, i: { ticketId: string }) => {
    gate(x); const t = (await x.c.query("select * from queue_tickets where org_id=$1 and id=$2", [x.orgId, i.ticketId])).rows[0]; if (!t) throw new DomainError("NOT_FOUND", "ticket");
    return { ...view(t), position: await position(x, t) };
  });
  void bad;
  return { queueJoin: join, queueCallNext: callNext, queueEvent: event, queueBoard: board, queueTicket: ticket };
}
