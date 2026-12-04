import { randomUUID } from "node:crypto";
import { DomainError as VfError, checkEquipment, maintenanceDue, recordMaintenance } from "@kiorly/vertical-framework";
import type { Equipment as Asset, MaintenanceKind, MaintenanceSchedule } from "@kiorly/vertical-framework";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Tx } from "./db.ts";
import type { Deps } from "./deps.ts";
import { featureOn, requireFeature } from "./pacs-integration.ts";

/**
 * S11 equipment register (Radiology side of KVF `assets`): maintenance and calibration schedules per machine (the centre's or the vendor's intervals; no
 * certification claim), the maintenance log, due states (OK, DUE_SOON, OVERDUE, NEVER_DONE) and downtime.
 *  - unplanned downtime now = the existing breakdown path: the machine goes OUT_OF_SERVICE (every booking, hold and slot listing already refuses it) and the
 *    affected bookings and exams are returned for rescheduling; closing it returns the machine to service.
 *  - planned downtime occupies the machine's slots (exclusion constraint), refused while bookings sit in the window (they are listed to move first).
 *  - a schedule marked blocksWhenLapsed (e.g. X-ray calibration) that is overdue puts the machine in CALIBRATION_LAPSED until it is recorded done.
 * radiology.equipment ON by default (without schedules nothing blocks).
 */
export const FLAG_EQUIPMENT = "radiology.equipment";
const conv = (e: unknown): never => { if (e instanceof VfError) throw new DomainError(e.code, e.message); throw e; };
const KINDS: MaintenanceKind[] = ["SERVICE", "CALIBRATION", "SAFETY_TEST", "QA"];
const today = (now: string) => now.slice(0, 10);

type Breakdown = (p: Principal, equipmentId: string, reason: string) => Promise<{ affectedBookings: string[]; affectedExams: string[] }>;
export function equipmentApi(d: Deps, x: { reportBreakdown: Breakdown }) {
  const { db } = d;
  async function asset(c: Tx, orgId: string, equipmentId: string): Promise<{ eq: Record<string, any>; a: Asset }> {
    const eq = (await c.query("select * from equipment where id=$1", [equipmentId])).rows[0]; if (!eq) throw new DomainError("NOT_FOUND", "equipment");
    const r = (await c.query("select * from equipment_assets where org_id=$1 and equipment_id=$2", [orgId, equipmentId])).rows[0];
    return { eq, a: { assetRef: eq.id, orgRef: orgId, branchRef: eq.branch_id, name: eq.name, category: r?.category ?? "IMAGING", ...(r?.serial_number ? { serialNumber: r.serial_number } : {}), resourceRefs: [eq.id], schedules: (r?.schedules ?? []) as MaintenanceSchedule[], ...(r?.retired_on ? { retiredOn: new Date(r.retired_on).toLocaleDateString("en-CA") } : {}) } };
  }
  /** CALIBRATION_LAPSED <-> IN_SERVICE from the schedules; an OUT_OF_SERVICE machine (breakdown) is left as it is. */
  async function reconcile(c: Tx, orgId: string, equipmentId: string, by: string) {
    const { eq, a } = await asset(c, orgId, equipmentId);
    const lapsed = (await featureOn(c, orgId, FLAG_EQUIPMENT)) && maintenanceDue(a, today(d.now())).some((m) => m.blocks);
    const to = eq.status === "IN_SERVICE" && lapsed ? "CALIBRATION_LAPSED" : eq.status === "CALIBRATION_LAPSED" && !lapsed ? "IN_SERVICE" : null;
    if (to) { await c.query("update equipment set status=$2 where id=$1", [equipmentId, to]); await audit(c, orgId, by, to === "IN_SERVICE" ? "EQUIPMENT_BACK_IN_SERVICE" : "EQUIPMENT_CALIBRATION_LAPSED", "equipment", equipmentId); }
    return to ?? eq.status;
  }
  async function setEquipmentAsset(p: Principal, equipmentId: string, i: { category?: unknown; serialNumber?: unknown; schedules?: unknown; retiredOn?: unknown }) {
    requirePermission(p, "radiology.equipment.manage");
    if (!Array.isArray(i.schedules) || (i.schedules as MaintenanceSchedule[]).some((s) => !KINDS.includes(s?.kind))) throw new DomainError("INVALID_INPUT", "schedules: [{ kind: SERVICE|CALIBRATION|SAFETY_TEST|QA, everyDays, warnDays?, blocksWhenLapsed?, lastDoneOn? }]");
    if (typeof i.category !== "string" || !i.category.trim()) throw new DomainError("INVALID_INPUT", "category is required");
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, FLAG_EQUIPMENT);
      const { a } = await asset(c, p.orgId, equipmentId);
      const next: Asset = { ...a, category: (i.category as string).trim(), ...(typeof i.serialNumber === "string" ? { serialNumber: i.serialNumber } : {}), schedules: (i.schedules as MaintenanceSchedule[]).map((s) => ({ kind: s.kind, everyDays: s.everyDays, ...(s.warnDays !== undefined ? { warnDays: s.warnDays } : {}), ...(s.blocksWhenLapsed ? { blocksWhenLapsed: true } : {}), ...(s.lastDoneOn ? { lastDoneOn: s.lastDoneOn } : {}) })), ...(typeof i.retiredOn === "string" ? { retiredOn: i.retiredOn } : {}) };
      try { checkEquipment(next); } catch (e) { conv(e); }
      await c.query("insert into equipment_assets(org_id,equipment_id,category,serial_number,schedules,retired_on,updated_by,updated_at) values($1,$2,$3,$4,$5,$6,$7,$8) on conflict (org_id,equipment_id) do update set category=excluded.category, serial_number=excluded.serial_number, schedules=excluded.schedules, retired_on=excluded.retired_on, updated_by=excluded.updated_by, updated_at=excluded.updated_at",
        [p.orgId, equipmentId, next.category, next.serialNumber ?? null, JSON.stringify(next.schedules), next.retiredOn ?? null, p.userId, d.now()]);
      await audit(c, p.orgId, p.userId, "EQUIPMENT_ASSET_SET", "equipment", equipmentId, { schedules: next.schedules.length });
      const status = await reconcile(c, p.orgId, equipmentId, p.userId);
      return { equipmentId, status, due: maintenanceDue(next, today(d.now())) };
    });
  }
  async function recordEquipmentMaintenance(p: Principal, equipmentId: string, i: { kind?: unknown; doneOn?: unknown; note?: unknown; certificateRef?: unknown }) {
    requirePermission(p, "radiology.equipment.manage");
    if (!KINDS.includes(i.kind as MaintenanceKind) || typeof i.doneOn !== "string") throw new DomainError("INVALID_INPUT", "kind and doneOn (YYYY-MM-DD) are required");
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, FLAG_EQUIPMENT);
      const { a } = await asset(c, p.orgId, equipmentId);
      const next = (() => { try { return recordMaintenance(a, i.kind as MaintenanceKind, i.doneOn as string, today(d.now())); } catch (e) { return conv(e); } })();
      await c.query("update equipment_assets set schedules=$3, updated_by=$4, updated_at=$5 where org_id=$1 and equipment_id=$2", [p.orgId, equipmentId, JSON.stringify(next.schedules), p.userId, d.now()]);
      const id = randomUUID();
      await c.query("insert into equipment_maintenance(org_id,id,equipment_id,kind,done_on,note,certificate_ref,recorded_by,recorded_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9)", [p.orgId, id, equipmentId, i.kind, i.doneOn, typeof i.note === "string" ? i.note.slice(0, 500) : null, typeof i.certificateRef === "string" ? i.certificateRef.slice(0, 120) : null, p.userId, d.now()]);
      await audit(c, p.orgId, p.userId, "EQUIPMENT_MAINTENANCE_RECORDED", "equipment", equipmentId, { kind: i.kind });
      return { equipmentId, status: await reconcile(c, p.orgId, equipmentId, p.userId), due: maintenanceDue(next, today(d.now())) };
    });
  }
  /** Unplanned (now: breakdown, machine out of service) or planned (a future window that keeps bookings off; refused while bookings sit in it). */
  async function openEquipmentDowntime(p: Principal, equipmentId: string, i: { reason?: unknown; startsAt?: unknown; endsAt?: unknown }) {
    requirePermission(p, "radiology.equipment.manage");
    if (typeof i.reason !== "string" || i.reason.trim().length < 3) throw new DomainError("REASON_REQUIRED", "a reason is required");
    const planned = i.startsAt !== undefined || i.endsAt !== undefined; const now = d.now(); const id = randomUUID();
    if (planned) {
      if (typeof i.startsAt !== "string" || typeof i.endsAt !== "string" || !(Date.parse(i.endsAt) > Date.parse(i.startsAt)) || Date.parse(i.startsAt) < Date.parse(now) - 60_000) throw new DomainError("INVALID_INPUT", "planned downtime needs a future startsAt and a later endsAt");
      return db.tenant(p.orgId, async (c) => {
        await requireFeature(c, p.orgId, FLAG_EQUIPMENT); await asset(c, p.orgId, equipmentId);
        await c.query("select pg_advisory_xact_lock(hashtext($1))", [`equip:${p.orgId}:${equipmentId}`]);
        const clash = (await c.query("select s.booking_id from equipment_slots s where s.equipment_id=$1 and s.active and s.during && tstzrange($2,$3)", [equipmentId, i.startsAt, i.endsAt])).rows.map((r) => r.booking_id as string);
        if (clash.length) throw Object.assign(new DomainError("DOWNTIME_CONFLICT", `${clash.length} booking(s) or hold(s) in this window must be moved first`), { details: { bookings: clash.filter((b) => !b.startsWith("hold:") && !b.startsWith("downtime:")) } });
        await c.query("insert into equipment_downtime(org_id,id,equipment_id,starts_at,ends_at,planned,reason,recorded_by) values($1,$2,$3,$4,$5,true,$6,$7)", [p.orgId, id, equipmentId, i.startsAt, i.endsAt, (i.reason as string).trim(), p.userId]);
        await c.query("insert into equipment_slots(id,org_id,equipment_id,booking_id,during) values($1,$2,$3,$4,tstzrange($5,$6,'[)'))", [randomUUID(), p.orgId, equipmentId, `downtime:${id}`, i.startsAt, i.endsAt]);
        await audit(c, p.orgId, p.userId, "EQUIPMENT_DOWNTIME_PLANNED", "equipment", equipmentId);
        return { downtimeId: id, planned: true, affectedBookings: [] as string[], affectedExams: [] as string[] };
      });
    }
    await db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, FLAG_EQUIPMENT); await asset(c, p.orgId, equipmentId);
      try { await c.query("insert into equipment_downtime(org_id,id,equipment_id,starts_at,planned,reason,recorded_by) values($1,$2,$3,$4,false,$5,$6)", [p.orgId, id, equipmentId, now, (i.reason as string).trim(), p.userId]); }
      catch (e) { if ((e as { code?: string }).code === "23505") throw new DomainError("ALREADY_DOWN", "this equipment already has open downtime"); throw e; }
    });
    const affected = await x.reportBreakdown(p, equipmentId, (i.reason as string).trim());
    return { downtimeId: id, planned: false, ...affected };
  }
  async function closeEquipmentDowntime(p: Principal, downtimeId: string) {
    requirePermission(p, "radiology.equipment.manage"); const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const r = (await c.query("select * from equipment_downtime where org_id=$1 and id=$2 for update", [p.orgId, downtimeId])).rows[0]; if (!r) throw new DomainError("NOT_FOUND", "downtime");
      if (r.planned) {
        // ending a planned window early frees the rest of it
        await c.query("update equipment_downtime set ends_at=least(ends_at,$3::timestamptz), closed_by=$4 where org_id=$1 and id=$2", [p.orgId, downtimeId, now, p.userId]);
        await c.query("update equipment_slots set active=false where booking_id=$1", [`downtime:${downtimeId}`]);
      } else {
        if (r.ends_at) throw new DomainError("INVALID_TRANSITION", "downtime already closed");
        await c.query("update equipment_downtime set ends_at=$3, closed_by=$4 where org_id=$1 and id=$2", [p.orgId, downtimeId, now, p.userId]);
        await c.query("update equipment set status='IN_SERVICE' where id=$1 and status='OUT_OF_SERVICE'", [r.equipment_id]);
      }
      await audit(c, p.orgId, p.userId, "EQUIPMENT_DOWNTIME_CLOSED", "equipment", r.equipment_id);
      return { downtimeId, equipmentId: r.equipment_id, status: await reconcile(c, p.orgId, r.equipment_id, p.userId) };
    });
  }
  /** The board: each machine's status, due items and downtime (open, and planned ahead). */
  async function equipmentBoard(p: Principal) {
    requirePermission(p, "radiology.view"); const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, FLAG_EQUIPMENT);
      const ids = (await c.query("select id from equipment order by id")).rows.map((r) => r.id as string);
      const out = [];
      for (const id of ids) {
        const { eq, a } = await asset(c, p.orgId, id);
        const dt = (await c.query("select id, starts_at, ends_at, planned, reason from equipment_downtime where org_id=$1 and equipment_id=$2 and (ends_at is null or ends_at > $3) order by starts_at", [p.orgId, id, now])).rows;
        out.push({ equipmentId: id, name: eq.name, modalities: eq.modalities, status: eq.status, category: a.category, serialNumber: a.serialNumber ?? null, due: maintenanceDue(a, today(now)),
          downtime: dt.map((r) => ({ id: r.id, startsAt: new Date(r.starts_at).toISOString(), endsAt: r.ends_at ? new Date(r.ends_at).toISOString() : null, planned: r.planned, reason: r.reason })) });
      }
      return { equipment: out, attention: out.filter((e) => e.status !== "IN_SERVICE" || e.due.some((m) => m.state !== "OK")).map((e) => e.equipmentId) };
    });
  }
  /** Daily: machines whose blocking schedule lapsed go to CALIBRATION_LAPSED (and back once recorded). */
  async function equipmentTick(): Promise<{ changed: number }> {
    let changed = 0;
    const rows = await db.system(async (c) => (await c.query("select org_id, equipment_id from equipment_assets")).rows);
    for (const r of rows) await db.tenant(r.org_id, async (c) => { const before = (await c.query("select status from equipment where id=$1", [r.equipment_id])).rows[0]?.status; const after = await reconcile(c, r.org_id, r.equipment_id, "equipment-tick"); if (before !== after) changed++; });
    return { changed };
  }
  return { setEquipmentAsset, recordEquipmentMaintenance, openEquipmentDowntime, closeEquipmentDowntime, equipmentBoard, equipmentTick };
}
