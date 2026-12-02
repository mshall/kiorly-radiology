import { DomainError } from "@kiorly/vertical-framework";
import { RECALL_KINDS, REMINDER_TEXT, appointmentEvent, appointmentReminders, assignChair, bookAppointment, dentistConflicts, dueDateAfter, freeSlots, mayMessage, openRecall, recallEvent } from "@kiorly/dental-domain";
import type { Appointment, AppointmentEvent, Chair, ChairBooking, PatientProfile, Recall, RecallEvent } from "@kiorly/dental-domain";
import { emit } from "./outbox.ts";
import { arr, bad, checkRev, ident, isoDate, notFound, num, oneOf, patientDob, row, str } from "./core.ts";
import type { Ctx, Deps, Op, Rec } from "./core.ts";
import { commsModeOf, dentalComms } from "./comms.ts";

const SCHED = ["dental.front_desk", "dental.plan", "dental.assist", "dental.admin"];
const apView = (r: Rec) => ({ id: r.id, rev: r.rv, appointment: r.appointment as Appointment });
const rcView = (r: Rec) => ({ id: r.id, rev: r.rv, recall: r.recall as Recall });
const ok = (x: Ctx, suffix = "") => ({ key: `${x.key}${suffix}`, actor: x.p.userId, at: x.now });

export function scheduleApi(d: Deps, op: Op) {
  const bookingsOf = async (x: Ctx, chairId: string, exceptId = ""): Promise<ChairBooking[]> =>
    (await x.c.query("select id, chair_id, starts_at, ends_at from chair_bookings where org_id=$1 and chair_id=$2 and active and id<>$3", [x.orgId, chairId, exceptId])).rows.map((r) => ({ chairId: r.chair_id, appointmentRef: r.id, start: (r.starts_at as Date).toISOString(), end: (r.ends_at as Date).toISOString() }));
  /** Serialises bookings of one dentist inside the transaction (released at commit). The chair is protected by an exclusion constraint; the dentist has no such constraint, so the lock is what makes the check race-free. */
  const lockDentist = (x: Ctx, dentistId: string) => x.c.query("select pg_advisory_xact_lock(hashtext($1))", [`dentist:${x.orgId}:${dentistId}`]);
  const liveOfDentist = async (x: Ctx, dentistId: string, start: string, end: string) =>
    (await x.c.query("select id, appointment->>'dentistId' as dentist_id, starts_at, ends_at from appointments where org_id=$1 and dentist_id=$2 and state in ('BOOKED','CONFIRMED','CHECKED_IN','IN_CHAIR') and starts_at < $4 and ends_at > $3", [x.orgId, dentistId, start, end])).rows
      .map((r) => ({ id: r.id as string, dentistId: r.dentist_id as string, start: (r.starts_at as Date).toISOString(), end: (r.ends_at as Date).toISOString() }));

  /** Chair row, turnover tail, conflict check and the exclusion-constrained booking row. Used by booking and by rescheduling. */
  async function holdChair(x: Ctx, id: string, chairId: string, start: string, end: string) {
    const ch = await row(x.c, "chairs" as never, x.orgId, chairId); const turnover = (await x.cfg()).chairTurnoverMinutes;
    const chair: Chair = { id: ch.id, branchId: ch.branch_id, label: ch.label, status: ch.status, capabilities: ch.capabilities };
    await x.c.query("select pg_advisory_xact_lock(hashtext($1))", [`chair:${x.orgId}:${ch.id}`]); // serialise one chair: overlapping inserts would otherwise deadlock inside the exclusion constraint
    assignChair(chair, await bookingsOf(x, ch.id), { chairId: ch.id, appointmentRef: id, start, end }, turnover);
    const tail = new Date(Date.parse(end) + turnover * 60_000).toISOString();
    await x.c.query("insert into chair_bookings(org_id,id,chair_id,starts_at,ends_at,turnover_minutes,during) values($1,$2,$3,$4,$5,$6,tstzrange($4::timestamptz,$7::timestamptz,'[)'))", [x.orgId, id, ch.id, start, end, turnover, tail]);
  }
  async function queueReminders(x: Ctx, a: Appointment) {
    const cfg = await x.cfg(); if (!cfg.remindersEnabled) return;
    const prof = ((await x.c.query("select profile from patients where org_id=$1 and patient_ref=$2", [x.orgId, a.patientRef])).rows[0]?.profile ?? undefined) as PatientProfile | undefined;
    for (const r of appointmentReminders(a.start, x.now)) {
      const optIn = mayMessage(prof);
      await x.c.query("insert into reminders(org_id,id,patient_ref,appointment_id,kind,channel,locale,scheduled_for,state,reason) values($1,$2,$3,$4,$5,'SMS',$6,$7,$8,$9) on conflict do nothing",
        [x.orgId, `rem:${a.id}:${r.kind}`, a.patientRef, a.id, r.kind, prof?.locale ?? "ar", r.at, optIn ? "PENDING" : "SKIPPED", optIn ? null : "NO_OPT_IN"]);
    }
  }
  async function openFollowUpRecall(x: Ctx, a: Appointment) {
    const open = await x.c.query("select 1 from recalls where org_id=$1 and patient_ref=$2 and kind='CHECKUP' and state in ('DUE','CONTACTED','BOOKED')", [x.orgId, a.patientRef]);
    if (open.rowCount) return;
    const id = `rc:${a.patientRef}:${a.id}`; const r = openRecall({ id, patientRef: a.patientRef, kind: "CHECKUP", dueOn: dueDateAfter(a.end, "CHECKUP", (await x.cfg()).recallDays) });
    await x.c.query("insert into recalls(org_id,id,patient_ref,kind,due_on,state,recall) values($1,$2,$3,$4,$5,$6,$7) on conflict do nothing", [x.orgId, id, r.patientRef, r.kind, r.dueOn, r.state.state, JSON.stringify(r)]);
  }

  const book = op({ name: "book-appointment", perm: SCHED, write: true, entity: "appointment" }, async (x, i: Rec) => {
    const id = ident(i.appointmentId, "appointmentId"); const patientRef = ident(i.patientRef, "patientRef"); await patientDob(x.c, x.orgId, patientRef);
    const a = bookAppointment({ id, patientRef, chairId: ident(i.chairId, "chairId"), dentistId: ident(i.dentistId, "dentistId"), start: isoDate(i.start, "start"), end: isoDate(i.end, "end"), reason: str(i.reason, "reason", 300),
      ...(i.planId ? { planId: ident(i.planId, "planId") } : {}), itemIds: arr<string>(i.itemIds ?? [], "itemIds").map((n) => ident(n, "itemIds")), procedureCodes: arr<string>(i.procedureCodes ?? [], "procedureCodes").map((n) => str(n, "procedureCodes", 30)) });
    if (a.planId) { const pl = await row(x.c, "plans", x.orgId, a.planId); if (pl.patient_ref !== patientRef) throw bad("the plan belongs to another patient"); }
    await lockDentist(x, a.dentistId); // two requests for the same dentist in different chairs must not both pass the check below
    const dc = dentistConflicts(await liveOfDentist(x, a.dentistId, a.start, a.end), a);
    if (dc.length) throw new DomainError("SLOT_UNAVAILABLE", `the dentist already has ${dc.join(", ")} at that time`);
    await holdChair(x, id, a.chairId, a.start, a.end);
    await x.c.query("insert into appointments(org_id,id,patient_ref,chair_id,dentist_id,starts_at,ends_at,state,appointment) values($1,$2,$3,$4,$5,$6,$7,$8,$9)", [x.orgId, id, patientRef, a.chairId, a.dentistId, a.start, a.end, a.state.state, JSON.stringify(a)]);
    await queueReminders(x, a);
    await emit(x.c, x.orgId, "DentalAppointmentStateChanged", { appointmentId: id, chairId: a.chairId, state: a.state.state, start: a.start, at: x.now }, `DentalAppointmentStateChanged:${id}:BOOKED`, x.now);
    if (i.recallId) { const rr = await row(x.c, "recalls", x.orgId, ident(i.recallId, "recallId"), true); const nr = recallEvent(rr.recall as Recall, "book", ok(x, ":recall"), id); await x.c.query("update recalls set recall=$3,state=$4,rv=rv+1 where org_id=$1 and id=$2", [x.orgId, rr.id, JSON.stringify(nr), nr.state.state]); }
    return apView(await row(x.c, "appointments", x.orgId, id));
  });
  const transition = op({ name: "appointment-event", perm: SCHED, write: true, entity: "appointment" }, async (x, i: Rec) => {
    const id = ident(i.appointmentId, "appointmentId"); const r = await row(x.c, "appointments", x.orgId, id, true); checkRev(r, i.expectedRev);
    const e = oneOf(i.event, "event", ["confirm", "check_in", "seat", "complete", "no_show", "cancel"] as readonly AppointmentEvent[]);
    if (e === "complete" && !x.p.permissions.some((q) => q === "dental.plan" || q === "dental.treat")) throw new DomainError("FORBIDDEN", "the dentist completes a visit");
    const a = appointmentEvent(r.appointment as Appointment, e, { ...ok(x), ...(i.note ? { note: str(i.note, "note", 200) } : {}) });
    await x.c.query("update appointments set appointment=$3, state=$4, rv=rv+1 where org_id=$1 and id=$2", [x.orgId, id, JSON.stringify(a), a.state.state]);
    if (e === "cancel" || e === "no_show") await x.c.query("update chair_bookings set active=false where org_id=$1 and id=$2", [x.orgId, id]);
    if (e === "cancel" || e === "no_show") await x.c.query("update reminders set state='SKIPPED', reason='APPOINTMENT_CLOSED' where org_id=$1 and appointment_id=$2 and state='PENDING'", [x.orgId, id]);
    if (e === "complete") {
      for (const rr of (await x.c.query("select * from recalls where org_id=$1 and state='BOOKED' and recall->>'appointmentId'=$2 for update", [x.orgId, id])).rows) {
        const nr = recallEvent(rr.recall as Recall, "complete", ok(x, `:recall:${rr.id}`)); await x.c.query("update recalls set recall=$3,state=$4,rv=rv+1 where org_id=$1 and id=$2", [x.orgId, rr.id, JSON.stringify(nr), nr.state.state]);
      }
      await openFollowUpRecall(x, a);
    }
    await emit(x.c, x.orgId, "DentalAppointmentStateChanged", { appointmentId: id, chairId: a.chairId, state: a.state.state, start: a.start, at: x.now }, `DentalAppointmentStateChanged:${id}:${a.state.state}`, x.now);
    return apView(await row(x.c, "appointments", x.orgId, id));
  });
  const reschedule = op({ name: "reschedule-appointment", perm: SCHED, write: true, entity: "appointment" }, async (x, i: Rec) => {
    const oldId = ident(i.appointmentId, "appointmentId"); const newId = ident(i.newAppointmentId, "newAppointmentId"); const r = await row(x.c, "appointments", x.orgId, oldId, true); checkRev(r, i.expectedRev);
    const old = r.appointment as Appointment; const start = isoDate(i.start, "start"), end = isoDate(i.end, "end"); const chairId = i.chairId ? ident(i.chairId, "chairId") : old.chairId;
    const next = bookAppointment({ id: newId, patientRef: old.patientRef, chairId, dentistId: i.dentistId ? ident(i.dentistId, "dentistId") : old.dentistId, start, end, reason: old.reason, ...(old.planId ? { planId: old.planId } : {}), itemIds: old.itemIds, procedureCodes: old.procedureCodes });
    const closed = appointmentEvent({ ...old, rescheduledTo: newId }, "reschedule", ok(x));
    await x.c.query("update chair_bookings set active=false where org_id=$1 and id=$2", [x.orgId, oldId]);
    await lockDentist(x, next.dentistId);
    const dc = dentistConflicts(await liveOfDentist(x, next.dentistId, next.start, next.end), next).filter((n) => n !== oldId);
    if (dc.length) throw new DomainError("SLOT_UNAVAILABLE", `the dentist already has ${dc.join(", ")} at that time`);
    await holdChair(x, newId, chairId, next.start, next.end);
    await x.c.query("update appointments set appointment=$3, state=$4, rv=rv+1 where org_id=$1 and id=$2", [x.orgId, oldId, JSON.stringify(closed), closed.state.state]);
    await x.c.query("update reminders set state='SKIPPED', reason='RESCHEDULED' where org_id=$1 and appointment_id=$2 and state='PENDING'", [x.orgId, oldId]);
    await x.c.query("insert into appointments(org_id,id,patient_ref,chair_id,dentist_id,starts_at,ends_at,state,appointment) values($1,$2,$3,$4,$5,$6,$7,$8,$9)", [x.orgId, newId, next.patientRef, chairId, next.dentistId, next.start, next.end, next.state.state, JSON.stringify(next)]);
    await queueReminders(x, next);
    await emit(x.c, x.orgId, "DentalAppointmentStateChanged", { appointmentId: oldId, chairId: old.chairId, state: "RESCHEDULED", start: old.start, at: x.now }, `DentalAppointmentStateChanged:${oldId}:RESCHEDULED`, x.now);
    await emit(x.c, x.orgId, "DentalAppointmentStateChanged", { appointmentId: newId, chairId, state: "BOOKED", start: next.start, at: x.now }, `DentalAppointmentStateChanged:${newId}:BOOKED`, x.now);
    return apView(await row(x.c, "appointments", x.orgId, newId));
  });
  const list = op({ name: "list-appointments", perm: ["dental.view"] }, async (x, i: { from?: string; to?: string; chairId?: string; dentistId?: string; patientRef?: string }) => {
    const from = i.from ?? new Date(Date.parse(x.now) - 86_400_000).toISOString(), to = i.to ?? new Date(Date.parse(x.now) + 7 * 86_400_000).toISOString();
    if (Date.parse(to) - Date.parse(from) > 62 * 86_400_000) throw bad("at most 62 days at a time");
    const rows = (await x.c.query("select * from appointments where org_id=$1 and starts_at >= $2 and starts_at < $3 and ($4::text is null or chair_id=$4) and ($5::text is null or dentist_id=$5) and ($6::text is null or patient_ref=$6) order by starts_at limit 500", [x.orgId, from, to, i.chairId ?? null, i.dentistId ?? null, i.patientRef ?? null])).rows;
    const names = new Map<string, string>((await x.c.query("select patient_ref, profile->>'fullName' n from patients where org_id=$1 and patient_ref = any($2::text[])", [x.orgId, rows.map((r) => r.patient_ref)])).rows.map((r) => [r.patient_ref, r.n ?? r.patient_ref]));
    return { appointments: rows.map((r) => ({ ...apView(r as Rec), patientName: names.get(r.patient_ref) ?? r.patient_ref })) };
  });
  const getAppt = op({ name: "get-appointment", perm: ["dental.view"] }, async (x, i: { appointmentId: string }) => apView(await row(x.c, "appointments", x.orgId, i.appointmentId)));
  const slots = op({ name: "free-slots", perm: ["dental.view"] }, async (x, i: { chairId: string; date: string; minutes?: number }) => {
    const cfg = await x.cfg(); const day = /^\d{4}-\d{2}-\d{2}$/.test(i.date) ? i.date : bad("date must be YYYY-MM-DD") as never;
    const minutes = Math.min(Math.max(Number(i.minutes) || 30, 5), 480);
    // Working hours are local clock hours of the organisation's time zone; the offset is derived for that date.
    const off = (h: number) => { const probe = new Date(`${day}T${String(h % 24).padStart(2, "0")}:00:00Z`); const loc = new Date(probe.toLocaleString("en-US", { timeZone: cfg.timezone })); return new Date(probe.getTime() - (loc.getTime() - probe.getTime())).toISOString(); };
    await row(x.c, "chairs" as never, x.orgId, i.chairId);
    const start = off(cfg.dayStartHour), end = cfg.dayEndHour === 24 ? new Date(Date.parse(off(0)) + 86_400_000).toISOString() : off(cfg.dayEndHour);
    return { chairId: i.chairId, date: day, timezone: cfg.timezone, minutes, slots: freeSlots(await bookingsOf(x, i.chairId), start, end, minutes, cfg.chairTurnoverMinutes) };
  });

  // ---- recalls and reminders
  const recallOpen = op({ name: "open-recall", perm: SCHED, write: true, entity: "recall" }, async (x, i: Rec) => {
    const id = ident(i.recallId, "recallId"); const patientRef = ident(i.patientRef, "patientRef"); await patientDob(x.c, x.orgId, patientRef);
    const kind = oneOf(i.kind, "kind", RECALL_KINDS); const dueOn = i.dueOn ? str(i.dueOn, "dueOn", 10) : dueDateAfter(x.now, kind, (await x.cfg()).recallDays);
    const r = openRecall({ id, patientRef, kind, dueOn, ...(i.note ? { note: str(i.note, "note", 300) } : {}) });
    await x.c.query("insert into recalls(org_id,id,patient_ref,kind,due_on,state,recall) values($1,$2,$3,$4,$5,$6,$7)", [x.orgId, id, patientRef, kind, dueOn, r.state.state, JSON.stringify(r)]);
    return rcView(await row(x.c, "recalls", x.orgId, id));
  });
  const recallDo = op({ name: "recall-event", perm: SCHED, write: true, entity: "recall" }, async (x, i: Rec) => {
    const id = ident(i.recallId, "recallId"); const r = await row(x.c, "recalls", x.orgId, id, true); checkRev(r, i.expectedRev);
    const e = oneOf(i.event, "event", ["contact", "book", "complete", "cancel", "unbook"] as readonly RecallEvent[]);
    const n = recallEvent(r.recall as Recall, e, ok(x), i.appointmentId ? ident(i.appointmentId, "appointmentId") : undefined);
    await x.c.query("update recalls set recall=$3,state=$4,rv=rv+1 where org_id=$1 and id=$2", [x.orgId, id, JSON.stringify(n), n.state.state]);
    return rcView(await row(x.c, "recalls", x.orgId, id));
  });
  const recallList = op({ name: "list-recalls", perm: ["dental.view"] }, async (x, i: { status?: string; patientRef?: string; dueBefore?: string }) => {
    const rows = (await x.c.query("select r.*, p.profile->>'fullName' name, p.profile->>'phone' phone, (p.profile->>'messagingOptIn')::boolean opt from recalls r left join patients p on p.org_id=r.org_id and p.patient_ref=r.patient_ref where r.org_id=$1 and ($2::text is null or r.patient_ref=$2) and ($3::date is null or r.due_on <= $3) and ($4::text='all' or r.state in ('DUE','CONTACTED','BOOKED')) order by r.due_on limit 300", [x.orgId, i.patientRef ?? null, i.dueBefore ?? null, i.status ?? "open"])).rows;
    const today = x.now.slice(0, 10);
    return { recalls: rows.map((r) => ({ ...rcView(r as Rec), patientRef: r.patient_ref, patientName: r.name ?? r.patient_ref, hasPhone: !!r.phone, optedIn: r.opt === true, overdue: (r.state === "DUE" || r.state === "CONTACTED") && (r.due_on as Date).toISOString().slice(0, 10) < today })) };
  });
  /** Queue a recall reminder for the patient (never sent without an opt-in). The worker below delivers whatever is due. */
  const recallRemind = op({ name: "remind-recall", perm: SCHED, write: true, entity: "reminder" }, async (x, i: Rec) => {
    const rid = ident(i.recallId, "recallId"); const r = await row(x.c, "recalls", x.orgId, rid, true); const rec = r.recall as Recall;
    const prof = ((await x.c.query("select profile from patients where org_id=$1 and patient_ref=$2", [x.orgId, rec.patientRef])).rows[0]?.profile ?? undefined) as PatientProfile | undefined; const opt = mayMessage(prof);
    const id = `rem:${rid}:${rec.contactAttempts + 1}`;
    await x.c.query("insert into reminders(org_id,id,patient_ref,recall_id,kind,channel,locale,scheduled_for,state,reason) values($1,$2,$3,$4,'RECALL_DUE',$5,$6,$7,$8,$9)", [x.orgId, id, rec.patientRef, rid, oneOf(i.channel ?? "SMS", "channel", ["SMS", "WHATSAPP", "EMAIL", "PUSH"]), prof?.locale ?? "ar", x.now, opt ? "PENDING" : "SKIPPED", opt ? null : "NO_OPT_IN"]);
    const n = recallEvent(rec, "contact", ok(x)); await x.c.query("update recalls set recall=$3,state=$4,rv=rv+1 where org_id=$1 and id=$2", [x.orgId, rid, JSON.stringify(n), n.state.state]);
    return { id, queued: opt, reason: opt ? null : "NO_OPT_IN" };
  });
  const reminderList = op({ name: "list-reminders", perm: ["dental.front_desk", "dental.admin"] }, async (x) => ({ reminders: (await x.c.query("select id, patient_ref, kind, channel, state, reason, attempts, scheduled_for, sent_at from reminders where org_id=$1 order by scheduled_for desc limit 200", [x.orgId])).rows }) );

  /**
   * Reminder worker (called by the scheduler, one organisation per run). Sends due PENDING reminders through the Notifier. With the simulated notifier nothing leaves
   * the system; with a real one the dental.messaging flag must be on, otherwise the reminder is SKIPPED with a reason (never silently lost).
   */
  async function runReminders(orgId: string) {
    const res = { sent: 0, failed: 0, skipped: 0 };
    await d.db.tenant(orgId, async (c) => {
      const now = d.now(); const rows = (await c.query("select * from reminders where org_id=$1 and state='PENDING' and scheduled_for <= $2 order by scheduled_for limit 100 for update skip locked", [orgId, now])).rows;
      const flagOn = !!(await c.query("select 1 from flag_state where org_id=$1 and key='dental.messaging' and enabled", [orgId])).rowCount;
      const hub = await commsModeOf(c, orgId); const comms = dentalComms(d);
      for (const r of rows) {
        if (hub === "primary") { // ADR-101: the hub sends; the request commits with the reminder state. dental.messaging still means "messaging allowed at all".
          if (!flagOn) { await c.query("update reminders set state='SKIPPED', reason='MESSAGING_FLAG_OFF' where org_id=$1 and id=$2", [orgId, r.id]); res.skipped++; continue; }
          const { req, reason } = await comms.reminderRequest(c, orgId, r, false);
          if (!req) { await c.query("update reminders set state='SKIPPED', reason=$3 where org_id=$1 and id=$2", [orgId, r.id, `HUB_${reason ?? "UNREACHABLE"}`.slice(0, 60)]); res.skipped++; continue; }
          const q = await comms.enqueue(c, req);
          await c.query("update reminders set state='SENT', provider_ref=$3, sent_at=$4, attempts=attempts+1 where org_id=$1 and id=$2", [orgId, r.id, `hub:${q.id}`, now]); res.sent++; continue;
        }
        if (hub === "shadow") { const { req } = await comms.reminderRequest(c, orgId, r, true); if (req) await comms.enqueue(c, req); }
        if (d.notifier?.mode === "real" && !flagOn) { await c.query("update reminders set state='SKIPPED', reason='MESSAGING_FLAG_OFF' where org_id=$1 and id=$2", [orgId, r.id]); res.skipped++; continue; }
        const tpl = REMINDER_TEXT[r.kind as keyof typeof REMINDER_TEXT]; const loc = r.locale === "en" ? "en" : "ar";
        let time = ""; if (r.appointment_id) { const a = (await c.query("select starts_at from appointments where org_id=$1 and id=$2", [orgId, r.appointment_id])).rows[0]; if (a) time = new Date(a.starts_at).toISOString().slice(11, 16) + " UTC"; }
        try {
          const out = await (d.notifier ?? { send: async () => ({ providerRef: "none" }) }).send({ idempotencyKey: `${orgId}:${r.id}`, patientRef: r.patient_ref, channel: r.channel, locale: loc, templateKey: r.kind, text: tpl[loc].replace("{time}", time) });
          await c.query("update reminders set state='SENT', provider_ref=$3, sent_at=$4, attempts=attempts+1 where org_id=$1 and id=$2", [orgId, r.id, out.providerRef, now]); res.sent++;
        } catch (e) {
          const dead = r.attempts + 1 >= 5;
          await c.query("update reminders set state=$3, reason=$4, attempts=attempts+1, scheduled_for=$5 where org_id=$1 and id=$2", [orgId, r.id, dead ? "FAILED" : "PENDING", String((e as Error).message).slice(0, 120), new Date(Date.parse(now) + 2 ** (r.attempts + 1) * 60_000).toISOString()]); res.failed++;
        }
      }
    });
    return res;
  }
  const chairList = op({ name: "list-chairs", perm: ["dental.view"] }, async (x) => ({ chairs: (await x.c.query("select id, branch_id, label, status, capabilities from chairs where org_id=$1 order by label", [x.orgId])).rows }));
  const chairStatus = op({ name: "set-chair-status", perm: ["dental.admin"], write: true, entity: "chair" }, async (x, i: Rec) => {
    const r = await x.c.query("update chairs set status=$3 where org_id=$1 and id=$2 returning id", [x.orgId, ident(i.chairId, "chairId"), oneOf(i.status, "status", ["ACTIVE", "MAINTENANCE", "OUT_OF_SERVICE"])]);
    if (!r.rowCount) throw notFound("chair"); return { id: r.rows[0].id, status: i.status };
  });
  void num;
  return { apptBook: book, apptEvent: transition, apptReschedule: reschedule, apptList: list, apptGet: getAppt, freeSlotsOp: slots, recallOpen, recallDo, recallList, recallRemind, reminderList, runReminders, chairList, chairStatus };
}
