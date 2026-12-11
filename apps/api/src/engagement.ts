import { randomBytes, randomUUID } from "node:crypto";
import { feedback, followupReminders } from "@kiorex/engines";
import { signSurveyToken, templateKeyFor } from "@kiorex/contracts";
import { DomainError as VfError, answerOffer, candidatesFor, lapsedOffers, makeOffers } from "@kiorly/vertical-framework";
import type { SlotOffer, WaitlistEntry, WaitPriority } from "@kiorly/vertical-framework";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission, requireRole } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Tx } from "./db.ts";
import type { Deps } from "./deps.ts";
import { featureOn, requireFeature } from "./pacs-integration.ts";

/**
 * S02 waitlist (KVF `waitlist`), S07 follow-up reminders (@kiorex/engines followupReminders) and S08 feedback (@kiorex/engines feedback), Radiology side.
 * Messages: only to patients who agreed to non-transactional messages (patient_messaging_consent, recorded by staff or by the patient, cleared by a hub
 * opt-out); queued in notifications_log and sent through the one notification port, i.e. the hub templates radiology.waitlist_offer, recall_reminder and
 * review_invitation (contracts 1.60.0) where the hub is on. Patients without consent are listed for a staff phone call, never messaged.
 * Priority on the waitlist is set by staff (clinical urgency), never by the patient. Nothing here decides care: a follow-up comes from the radiologist's
 * coded recommendation (R02), a complaint is for the manager. Flags (ON by default): radiology.waitlist, radiology.followup_reminders, radiology.feedback.
 */
export const FLAG_WAITLIST = "radiology.waitlist", FLAG_RECALLS = "radiology.followup_reminders", FLAG_FEEDBACK = "radiology.feedback";
const PRIORITIES: WaitPriority[] = ["URGENT", "SOON", "ROUTINE"];
const bad = (m: string) => new DomainError("INVALID_INPUT", m);
const conv = (e: unknown): never => { if (e instanceof VfError) throw new DomainError(e.code, e.message); throw e; };
const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : undefined);
const day = (v: unknown) => new Date(v as string).toLocaleDateString("en-CA");

/** Radiology follow-up reminder: recommended imaging (R02 coded follow-ups), reminded from 14 days before, overdue 14 days after, lapsed after 90; 3 attempts a week apart. */
export const RECALL_RULE: followupReminders.FollowupRule = { id: "radiology-recommended", vertical: "RADIOLOGY", kind: "RECOMMENDED", label: "Recommended follow-up imaging", leadDays: 14, graceDays: 14, lapseDays: 90, maxAttempts: 3, attemptSpacingDays: 7,
  purpose: "RECALL_REMINDER", templateKey: templateKeyFor("kiorly-radiology", "RECALL_REMINDER") ?? "radiology.recall_reminder", channels: ["PUSH"] };
/** Post-visit survey: recommend score (required) and an optional comment; a score of 6 or less opens a complaint for the manager. */
export const SURVEY: Omit<feedback.Survey, "orgRef"> = { surveyId: "radiology-visit", version: 1, lowScore: { nps: 6 }, questions: [
  { id: "nps", kind: "NPS", required: true, label: { en: "How likely are you to recommend us to a friend?", ar: "ما مدى احتمال أن توصي بنا لصديق؟" } },
  { id: "comment", kind: "TEXT", required: false, label: { en: "Anything we should improve?", ar: "هل هناك ما يمكننا تحسينه؟" } }] };
const SLA: feedback.TicketSla = { ackHours: 24, resolveHours: 72 };
const INVITE_DELAY_HOURS = 2;

type Book = (p: Principal, i: { serviceId: string; patientKey: string; equipmentId: string; start: string; end: string; referralId?: string; referralItemId?: string }) => Promise<{ bookingId: string }>;
type Event = (p: Principal, id: string, ev: "confirm", key: string) => Promise<unknown>;

export function engagementApi(d: Deps, x: { createBooking: Book; bookingEvent: Event }) {
  const { db } = d;
  const sys = (orgId: string): Principal => ({ userId: "waitlist", orgId, role: "STAFF", permissions: ["radiology.register"], departmentIds: "*" } as Principal);

  // ================= messaging consent =================
  async function consentOf(c: Tx, orgId: string, keys: string[]): Promise<Set<string>> {
    if (!keys.length) return new Set();
    return new Set((await c.query("select patient_key from patient_messaging_consent where org_id=$1 and patient_key = any($2) and consent and not opted_out", [orgId, keys])).rows.map((r) => r.patient_key as string));
  }
  async function writeConsent(c: Tx, orgId: string, patientKey: string, consent: boolean, source: "STAFF" | "PATIENT_APP", by: string) {
    await c.query("insert into patient_messaging_consent(org_id,patient_key,consent,opted_out,source,recorded_by,recorded_at) values($1,$2,$3,false,$4,$5,$6) on conflict (org_id,patient_key) do update set consent=excluded.consent, opted_out=false, source=excluded.source, recorded_by=excluded.recorded_by, recorded_at=excluded.recorded_at",
      [orgId, patientKey, consent, source, by, d.now()]);
    await audit(c, orgId, by, consent ? "MESSAGING_CONSENT_GIVEN" : "MESSAGING_CONSENT_WITHDRAWN", "patient", patientKey, { source });
    return { patientKey, consent };
  }
  async function setMessagingConsent(p: Principal, patientKey: string, i: { consent?: unknown }) {
    requirePermission(p, "radiology.register"); if (typeof i.consent !== "boolean") throw bad("consent must be true or false");
    return db.tenant(p.orgId, async (c) => { if (!(await c.query("select 1 from patients where patient_key=$1", [patientKey])).rowCount) throw new DomainError("NOT_FOUND", "patient"); return writeConsent(c, p.orgId, patientKey, i.consent as boolean, "STAFF", p.userId); });
  }
  async function myMessagingConsent(p: Principal, i: { consent?: unknown }) {
    requireRole(p, "PATIENT"); if (!p.patientKey) throw new DomainError("FORBIDDEN", "no patient identity"); if (typeof i.consent !== "boolean") throw bad("consent must be true or false");
    return db.tenant(p.orgId, (c) => writeConsent(c, p.orgId, p.patientKey!, i.consent as boolean, "PATIENT_APP", p.userId));
  }
  const queue = (c: Tx, orgId: string, key: string, patientKey: string, template: string, data: Record<string, unknown>) =>
    c.query("insert into notifications_log(org_id,idempotency_key,recipient,template,channel,data) values($1,$2,$3,$4,'PUSH',$5) on conflict (idempotency_key) do nothing", [orgId, key, `pt-${patientKey}`, template, JSON.stringify(data)]);

  // ================= S02 waitlist =================
  const entryView = (r: Record<string, any>) => ({ id: r.id, patientKey: r.patient_key, serviceId: r.service_id, equipmentId: r.equipment_id, priority: r.priority, state: r.state, joinedAt: iso(r.joined_at), earliest: iso(r.earliest) ?? null, latest: iso(r.latest) ?? null, weekdays: r.weekdays, bookingId: r.booking_id });
  async function addToWaitlist(p: Principal, i: { patientKey?: unknown; serviceId?: unknown; equipmentId?: unknown; priority?: unknown; earliest?: unknown; latest?: unknown; weekdays?: unknown; referralId?: unknown; referralItemId?: unknown }) {
    requirePermission(p, "radiology.register");
    if (typeof i.patientKey !== "string" || typeof i.serviceId !== "string") throw bad("patientKey and serviceId are required");
    const priority = (i.priority ?? "ROUTINE") as WaitPriority; if (!PRIORITIES.includes(priority)) throw bad("priority must be URGENT, SOON or ROUTINE");
    const weekdays = (i.weekdays ?? []) as number[]; if (!Array.isArray(weekdays) || weekdays.some((w) => !Number.isInteger(w) || w < 0 || w > 6)) throw bad("weekdays are 0 (Sunday) to 6");
    for (const k of ["earliest", "latest"] as const) if (i[k] !== undefined && (typeof i[k] !== "string" || !Number.isFinite(Date.parse(i[k] as string)))) throw bad(`${k} must be an ISO date-time`);
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, FLAG_WAITLIST);
      if (!(await c.query("select 1 from patients where patient_key=$1", [i.patientKey])).rowCount) throw new DomainError("NOT_FOUND", "patient");
      if (!(await c.query("select 1 from services where id=$1", [i.serviceId])).rowCount) throw new DomainError("NOT_FOUND", "service");
      const id = randomUUID();
      try {
        await c.query("insert into waitlist_entries(org_id,id,patient_key,service_id,equipment_id,priority,state,joined_at,earliest,latest,weekdays,referral_id,referral_item_id,created_by) values($1,$2,$3,$4,$5,$6,'WAITING',$7,$8,$9,$10,$11,$12,$13)",
          [p.orgId, id, i.patientKey, i.serviceId, typeof i.equipmentId === "string" ? i.equipmentId : null, priority, d.now(), i.earliest ?? null, i.latest ?? null, weekdays, typeof i.referralId === "string" ? i.referralId : null, typeof i.referralItemId === "string" ? i.referralItemId : null, p.userId]);
      } catch (e) { if ((e as { code?: string }).code === "23505") throw new DomainError("DUPLICATE", "this patient is already waiting for this service"); throw e; }
      await audit(c, p.orgId, p.userId, "WAITLIST_JOINED", "waitlist_entry", id, { priority });
      return entryView((await c.query("select * from waitlist_entries where org_id=$1 and id=$2", [p.orgId, id])).rows[0]);
    });
  }
  async function listWaitlist(p: Principal, q: { state?: string } = {}) {
    requirePermission(p, "radiology.view");
    return db.tenant(p.orgId, async (c) => ({ entries: (await c.query("select * from waitlist_entries where org_id=$1 and ($2::text is null or state=$2) order by joined_at limit 500", [p.orgId, q.state ?? null])).rows.map(entryView) }));
  }
  async function removeFromWaitlist(p: Principal, id: string, i: { reason?: unknown }) {
    requirePermission(p, "radiology.register"); if (typeof i.reason !== "string" || i.reason.trim().length < 3) throw new DomainError("REASON_REQUIRED", "a reason is required");
    return db.tenant(p.orgId, async (c) => {
      const u = await c.query("update waitlist_entries set state='REMOVED', removed_reason=$3 where org_id=$1 and id=$2 and state in ('WAITING','OFFERED') returning *", [p.orgId, id, (i.reason as string).trim()]);
      if (!u.rowCount) throw new DomainError("NOT_FOUND", "open waitlist entry");
      await c.query("update slot_offers set state='LAPSED' where org_id=$1 and entry_id=$2 and state='OPEN'", [p.orgId, id]);
      await audit(c, p.orgId, p.userId, "WAITLIST_REMOVED", "waitlist_entry", id); return entryView(u.rows[0]);
    });
  }
  /** Offers a freed slot to the next suitable waiting patients (first `fanOut`, default 3, answering within `minutes`, default 30). Called by staff or on a cancellation. */
  async function offerSlot(p: Principal, i: { serviceId?: unknown; equipmentId?: unknown; start?: unknown; end?: unknown; fanOut?: unknown; minutes?: unknown }) {
    requirePermission(p, "radiology.register");
    if (typeof i.serviceId !== "string" || typeof i.equipmentId !== "string" || typeof i.start !== "string" || typeof i.end !== "string") throw bad("serviceId, equipmentId, start and end are required");
    const startsAt = new Date(i.start).toISOString(), endsAt = new Date(i.end).toISOString(); const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, FLAG_WAITLIST);
      const tz = (await c.query("select timezone from organizations where id=$1", [p.orgId])).rows[0]?.timezone ?? "Africa/Cairo";
      const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(new Date(startsAt)));
      const slotRef = `${i.equipmentId}@${startsAt}`;
      if ((await c.query("select 1 from slot_offers where org_id=$1 and slot_ref=$2 and state in ('OPEN','ACCEPTED')", [p.orgId, slotRef])).rowCount) throw new DomainError("DUPLICATE", "this slot is already on offer");
      const rows = (await c.query("select * from waitlist_entries where org_id=$1 and service_id=$2 and state='WAITING'", [p.orgId, i.serviceId])).rows;
      const ok = await consentOf(c, p.orgId, rows.map((r) => r.patient_key));
      const entries: WaitlistEntry[] = rows.map((r) => ({ entryId: r.id, patientRef: r.patient_key, serviceRef: r.service_id, ...(r.equipment_id ? { resourceRef: r.equipment_id } : {}), priority: r.priority, joinedAt: iso(r.joined_at)!, state: r.state,
        ...(r.earliest ? { earliest: iso(r.earliest) } : {}), ...(r.latest ? { latest: iso(r.latest) } : {}), weekdays: r.weekdays, contactConsent: ok.has(r.patient_key) }));
      const cand = (() => { try { return candidatesFor(entries, { startsAt, endsAt, serviceRef: i.serviceId as string, resourceRef: i.equipmentId as string, weekday }); } catch (e) { return conv(e); } })();
      const offers = (() => { try { return makeOffers({ startsAt, endsAt, slotRef }, cand.message, { now, newId: randomUUID, ...(i.fanOut !== undefined ? { fanOut: Number(i.fanOut) } : {}), ...(i.minutes !== undefined ? { minutes: Number(i.minutes) } : {}) }); } catch (e) { return conv(e); } })();
      for (const o of offers) {
        const e = rows.find((r) => r.id === o.entryId)!;
        await c.query("insert into slot_offers(org_id,id,slot_ref,entry_id,patient_key,service_id,equipment_id,starts_at,ends_at,offered_at,expires_at,state) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'OPEN')", [p.orgId, o.offerId, slotRef, o.entryId, e.patient_key, i.serviceId, i.equipmentId, startsAt, endsAt, now, o.expiresAt]);
        await c.query("update waitlist_entries set state='OFFERED' where org_id=$1 and id=$2", [p.orgId, o.entryId]);
        await queue(c, p.orgId, `offer:${o.offerId}`, e.patient_key, "radiology_waitlist_offer", { offerId: o.offerId, startsAt });
      }
      await audit(c, p.orgId, p.userId, "SLOT_OFFERED", "slot", slotRef, { offers: offers.length, phoneOnly: cand.phoneOnly.length });
      return { slotRef, offers: offers.map((o) => ({ offerId: o.offerId, entryId: o.entryId, expiresAt: o.expiresAt })), phoneOnly: cand.phoneOnly.map((e) => ({ entryId: e.entryId, patientKey: e.patientRef, priority: e.priority })) };
    });
  }
  /** On a cancellation: offer the freed slot when it is still ahead and the waitlist is on. Never throws into the cancellation. */
  async function offerFreedSlot(orgId: string, bookingId: string) {
    const b = await db.tenant(orgId, async (c) => (await featureOn(c, orgId, FLAG_WAITLIST)) ? (await c.query("select b.service_id, b.starts_at, b.ends_at, s.equipment_id from bookings b join equipment_slots s on s.booking_id=b.id where b.id=$1", [bookingId])).rows[0] : undefined);
    if (!b?.starts_at || new Date(b.starts_at).getTime() <= Date.parse(d.now())) return null;
    return offerSlot(sys(orgId), { serviceId: b.service_id, equipmentId: b.equipment_id, start: iso(b.starts_at), end: iso(b.ends_at) }).catch(() => null);
  }
  /** The patient (own offers only) or staff on the phone answers. The first acceptance books the slot; later ones are told TAKEN. */
  async function answerSlotOffer(p: Principal, offerId: string, i: { answer?: unknown }) {
    if (p.role === "PATIENT") { if (!p.patientKey) throw new DomainError("FORBIDDEN", "no patient identity"); } else requirePermission(p, "radiology.register");
    if (i.answer !== "ACCEPT" && i.answer !== "DECLINE") throw bad("answer must be ACCEPT or DECLINE");
    const now = d.now();
    const step = await db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, FLAG_WAITLIST);
      const mine = (await c.query("select * from slot_offers where org_id=$1 and id=$2", [p.orgId, offerId])).rows[0];
      if (!mine || (p.role === "PATIENT" && mine.patient_key !== p.patientKey)) throw new DomainError("NOT_FOUND", "offer");
      const rows = (await c.query("select * from slot_offers where org_id=$1 and slot_ref=$2 order by id for update", [p.orgId, mine.slot_ref])).rows;
      const offers: SlotOffer[] = rows.map((r) => ({ offerId: r.id, entryId: r.entry_id, slotRef: r.slot_ref, startsAt: iso(r.starts_at)!, endsAt: iso(r.ends_at)!, offeredAt: iso(r.offered_at)!, expiresAt: iso(r.expires_at)!, state: r.state }));
      const out = (() => { try { return answerOffer(offers, offerId, i.answer as "ACCEPT" | "DECLINE", now); } catch (e) { return conv(e); } })();
      for (const o of out.offers) {
        const before = rows.find((r) => r.id === o.offerId)!; if (before.state === o.state) continue;
        await c.query("update slot_offers set state=$3, answered_at=case when id=$4 then $5::timestamptz else answered_at end where org_id=$1 and id=$2", [p.orgId, o.offerId, o.state, offerId, now]);
        if (o.state !== "ACCEPTED") await c.query("update waitlist_entries set state='WAITING' where org_id=$1 and id=$2 and state='OFFERED'", [p.orgId, o.entryId]);
      }
      await audit(c, p.orgId, p.userId, `SLOT_OFFER_${out.result}`, "slot_offer", offerId);
      return { result: out.result, offer: mine };
    });
    if (step.result !== "ACCEPTED") return { offerId, result: step.result };
    const o = step.offer; const entry = await db.tenant(p.orgId, async (c) => (await c.query("select * from waitlist_entries where org_id=$1 and id=$2", [p.orgId, o.entry_id])).rows[0]);
    try {
      const b = await x.createBooking(sys(p.orgId), { serviceId: o.service_id, patientKey: o.patient_key, equipmentId: o.equipment_id, start: iso(o.starts_at)!, end: iso(o.ends_at)!, ...(entry?.referral_id ? { referralId: entry.referral_id, referralItemId: entry.referral_item_id } : {}) });
      const st = await db.tenant(p.orgId, async (c) => (await c.query("select state from bookings where id=$1", [b.bookingId])).rows[0]?.state);
      if (st === "REQUESTED") await x.bookingEvent(sys(p.orgId), b.bookingId, "confirm", `waitlist-confirm:${b.bookingId}`);
      await db.tenant(p.orgId, async (c) => {
        await c.query("update slot_offers set booking_id=$3 where org_id=$1 and id=$2", [p.orgId, offerId, b.bookingId]);
        await c.query("update waitlist_entries set state='BOOKED', booking_id=$3 where org_id=$1 and id=$2", [p.orgId, o.entry_id, b.bookingId]);
      });
      return { offerId, result: "ACCEPTED" as const, bookingId: b.bookingId };
    } catch {
      // the slot was booked another way in the meantime: this acceptance books nothing and the patient keeps their place in line
      await db.tenant(p.orgId, async (c) => { await c.query("update slot_offers set state='TAKEN' where org_id=$1 and id=$2", [p.orgId, offerId]); await c.query("update waitlist_entries set state='WAITING' where org_id=$1 and id=$2 and state='OFFERED'", [p.orgId, o.entry_id]); });
      return { offerId, result: "TAKEN" as const };
    }
  }
  /** Lapses unanswered offers; their patients go back to waiting. */
  async function waitlistTick(): Promise<{ lapsed: number }> {
    const now = d.now(); let lapsed = 0;
    const orgs = await db.system(async (c) => (await c.query("select distinct org_id from slot_offers where state='OPEN' and expires_at <= $1", [now])).rows.map((r) => r.org_id as string));
    for (const orgId of orgs) await db.tenant(orgId, async (c) => {
      const rows = (await c.query("select * from slot_offers where org_id=$1 and state='OPEN' for update", [orgId])).rows;
      const gone = lapsedOffers(rows.map((r) => ({ offerId: r.id, entryId: r.entry_id, slotRef: r.slot_ref, startsAt: iso(r.starts_at)!, endsAt: iso(r.ends_at)!, offeredAt: iso(r.offered_at)!, expiresAt: iso(r.expires_at)!, state: r.state })), now);
      for (const o of gone) { await c.query("update slot_offers set state='LAPSED' where org_id=$1 and id=$2", [orgId, o.offerId]); await c.query("update waitlist_entries set state='WAITING' where org_id=$1 and id=$2 and state='OFFERED'", [orgId, o.entryId]); lapsed++; }
    });
    return { lapsed };
  }
  async function myOffers(p: Principal) {
    requireRole(p, "PATIENT"); if (!p.patientKey) throw new DomainError("FORBIDDEN", "no patient identity");
    return db.tenant(p.orgId, async (c) => ({ offers: (await c.query("select id, service_id, starts_at, ends_at, expires_at, state from slot_offers where org_id=$1 and patient_key=$2 and state='OPEN' order by starts_at", [p.orgId, p.patientKey])).rows.map((r) => ({ offerId: r.id, serviceId: r.service_id, startsAt: iso(r.starts_at), endsAt: iso(r.ends_at), expiresAt: iso(r.expires_at), state: r.state })) }));
  }

  // ================= S07 follow-up reminders =================
  async function subjectsFor(c: Tx, orgId: string) {
    const rows = (await c.query("select id, patient_key, due_on from report_followups where org_id=$1 and status='OPEN' and due_on is not null", [orgId])).rows;
    const ok = await consentOf(c, orgId, rows.map((r) => r.patient_key));
    // one subject per follow-up (a patient may have two recommendations); the subject ref is the follow-up id, the patient is looked up when queuing
    const subjects: followupReminders.FollowupSubject[] = rows.map((r) => ({ subjectRef: r.id, orgRef: orgId, anchors: { recommendedOn: day(r.due_on) }, channels: { PUSH: { consent: ok.has(r.patient_key), optedOut: false } } }));
    return { rows, subjects };
  }
  async function recallDueList(p: Principal) {
    requirePermission(p, "radiology.view"); const today = d.now().slice(0, 10);
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, FLAG_RECALLS);
      const { rows, subjects } = await subjectsFor(c, p.orgId);
      const due = followupReminders.dueList([RECALL_RULE], subjects, p.orgId, today);
      const attempts = (await c.query("select followup_id, count(*)::int n, max(sent_on) last from recall_attempts where org_id=$1 group by 1", [p.orgId])).rows;
      const ok = new Set(subjects.filter((s) => s.channels.PUSH?.consent).map((s) => s.subjectRef));
      return { items: due.map((i) => { const r = rows.find((x) => x.id === i.subjectRef)!; const a = attempts.find((x) => x.followup_id === i.subjectRef); return { followupId: i.subjectRef, patientKey: r.patient_key, dueOn: i.dueOn, status: i.status, reminders: a?.n ?? 0, lastReminderOn: a?.last ? day(a.last) : null, contact: ok.has(i.subjectRef) ? "MESSAGE" : "PHONE" }; }) };
    });
  }
  async function recallTick(): Promise<{ queued: number; skipped: number }> {
    const today = d.now().slice(0, 10); let queued = 0, skipped = 0;
    const orgs = await db.system(async (c) => (await c.query("select distinct org_id from report_followups where status='OPEN'")).rows.map((r) => r.org_id as string));
    for (const orgId of orgs) await db.tenant(orgId, async (c) => {
      if (!(await featureOn(c, orgId, FLAG_RECALLS))) return;
      const { rows, subjects } = await subjectsFor(c, orgId);
      const due = followupReminders.dueList([RECALL_RULE], subjects, orgId, today);
      const attempts: followupReminders.Attempt[] = (await c.query("select rule_id, followup_id, due_on, sent_on from recall_attempts where org_id=$1", [orgId])).rows.map((r) => ({ ruleId: r.rule_id, subjectRef: r.followup_id, dueOn: day(r.due_on), sentOn: day(r.sent_on) }));
      const plan = followupReminders.planReminders([RECALL_RULE], subjects, due, attempts, today);
      skipped += plan.skipped.length;
      for (const s of plan.send) {
        const fid = s.recipient.ref; const r = rows.find((x) => x.id === fid); if (!r) continue;
        const ins = await c.query("insert into recall_attempts(org_id,idempotency_key,rule_id,followup_id,patient_key,due_on,sent_on) values($1,$2,$3,$4,$5,$6,$7) on conflict do nothing", [orgId, s.idempotencyKey, RECALL_RULE.id, fid, r.patient_key, s.variables.dueOn, today]);
        if (!ins.rowCount) continue;
        await queue(c, orgId, `recall:${s.idempotencyKey}`.slice(0, 200), r.patient_key, "radiology_recall_reminder", { followupId: fid }); queued++;
      }
    });
    return { queued, skipped };
  }
  /** Outcome per reminded follow-up (booked, declined, no response) from the follow-ups closed in R02. */
  async function recallStats(p: Principal) {
    requirePermission(p, "radiology.view");
    return db.tenant(p.orgId, async (c) => {
      const attempts: followupReminders.Attempt[] = (await c.query("select rule_id, followup_id, due_on, sent_on from recall_attempts where org_id=$1", [p.orgId])).rows.map((r) => ({ ruleId: r.rule_id, subjectRef: r.followup_id, dueOn: day(r.due_on), sentOn: day(r.sent_on) }));
      const map: Record<string, followupReminders.FollowupOutcome> = { BOOKED: "BOOKED", DONE: "BOOKED", DECLINED: "DECLINED", LOST_TO_FOLLOW_UP: "NO_RESPONSE" };
      const outcomes: followupReminders.OutcomeRecord[] = (await c.query("select id, status, due_on, closed_at from report_followups where org_id=$1 and id = any($2)", [p.orgId, [...new Set(attempts.map((a) => a.subjectRef))]])).rows
        .filter((r) => map[r.status]).map((r) => ({ ruleId: RECALL_RULE.id, subjectRef: r.id, dueOn: day(r.due_on), outcome: map[r.status]!, at: iso(r.closed_at) ?? d.now() }));
      return { stats: followupReminders.outcomeStats(attempts, outcomes) };
    });
  }

  // ================= S08 feedback =================
  const survey = (orgId: string): feedback.Survey => ({ ...SURVEY, orgRef: orgId });
  /** Review invitations for completed visits (2 hours after completion), once per visit, only with consent. */
  async function feedbackTick(): Promise<{ queued: number }> {
    const now = d.now(); let queued = 0;
    const rows = await db.system(async (c) => (await c.query("select b.id, b.org_id, b.branch_id, b.patient_key, b.ends_at from bookings b where b.state='COMPLETED' and coalesce(b.ends_at, b.created_at) > $1::timestamptz - interval '7 days' and coalesce(b.ends_at, b.created_at) <= $1::timestamptz - interval '2 hours'", [now])).rows);
    for (const r of rows) await db.tenant(r.org_id, async (c) => {
      if (!(await featureOn(c, r.org_id, FLAG_FEEDBACK))) return;
      if ((await c.query("select 1 from feedback_responses where org_id=$1 and booking_id=$2", [r.org_id, r.id])).rowCount) return;
      const consent = (await consentOf(c, r.org_id, [r.patient_key])).has(r.patient_key);
      const plan = feedback.planInvitation({ orgRef: r.org_id, visitRef: r.id, subjectRef: r.patient_key, visitEndedAt: iso(r.ends_at) ?? now, delayHours: INVITE_DELAY_HOURS, consent, optedOut: false, templateKey: templateKeyFor("kiorly-radiology", "REVIEW_INVITATION") ?? "radiology.review_invitation", channels: ["PUSH"] });
      if (!plan) return;
      // contracts 1.63.0: with the Kiorex webhook key configured, the invitation links to the shared Kiorex survey page (sv1 token, opaque survey reference)
      let surveyToken: string | undefined;
      if (d.surveySigner && d.surveySigner.secret.length >= 16) {
        const ref = (await c.query("select survey_ref, expires_at from survey_invitations where org_id=$1 and booking_id=$2", [r.org_id, r.id])).rows[0]
          ?? (await c.query("insert into survey_invitations(org_id,survey_ref,booking_id,patient_key,expires_at,created_at) values($1,$2,$3,$4,$5,$6) returning survey_ref, expires_at", [r.org_id, `sv_${randomBytes(12).toString("base64url")}`, r.id, r.patient_key, new Date(Date.parse(now) + 14 * 86_400_000).toISOString(), now])).rows[0];
        const name = String((await c.query("select name from organizations where id=$1", [r.org_id])).rows[0]?.name ?? "").trim().slice(0, 60) || "Radiology";
        try { surveyToken = signSurveyToken(d.surveySigner.secret, { product: "RADIOLOGY", clientKey: d.surveySigner.clientKey, orgRef: r.org_id, orgName: name, surveyRef: ref.survey_ref, expiresAt: new Date(ref.expires_at), providerRef: r.branch_id /* contracts 1.67.0: the imaging facility Kiorly lists, so the review shows on that centre's profile */ } as never); } catch { surveyToken = undefined; }
      }
      const x2 = await queue(c, r.org_id, `review:${r.id}`, r.patient_key, "radiology_review_invitation", { bookingId: r.id, ...(surveyToken ? { surveyToken } : {}) }); queued += x2.rowCount ?? 0;
    });
    return { queued };
  }
  async function recordFeedback(c: Tx, orgId: string, by: string, bookingId: string, patientKey: string, answers: unknown, channel: "PATIENT_APP" | "STAFF", fixedId?: string) {
    if (!answers || typeof answers !== "object" || Array.isArray(answers)) throw bad("answers must be an object");
    const b = (await c.query("select id, patient_key, state from bookings where id=$1", [bookingId])).rows[0];
    if (!b || b.patient_key !== patientKey) throw new DomainError("NOT_FOUND", "visit");
    if (b.state !== "COMPLETED") throw new DomainError("INVALID_TRANSITION", "feedback is for a completed visit");
    const id = fixedId ?? randomUUID(); const now = d.now(); const s = survey(orgId);
    const r: feedback.SurveyResponse = { responseId: id, surveyId: s.surveyId, surveyVersion: s.version, orgRef: orgId, visitRef: bookingId, subjectRef: patientKey, answers: answers as feedback.SurveyResponse["answers"], submittedAt: now };
    const issues = feedback.validateResponse(s, r); if (issues.length) throw new DomainError("FEEDBACK_INVALID", issues.join("; "));
    const low = feedback.isLowScore(s, r);
    const ins = await c.query("insert into feedback_responses(org_id,id,booking_id,patient_key,survey_version,answers,nps,low,channel,submitted_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict (org_id,booking_id) do nothing", [orgId, id, bookingId, patientKey, s.version, JSON.stringify(answers), typeof r.answers.nps === "number" ? r.answers.nps : null, low, channel, now]);
    if (!ins.rowCount) throw new DomainError("DUPLICATE", "feedback for this visit was already given");
    let complaintId: string | null = null;
    if (low) {
      const desk = new feedback.ComplaintDesk(SLA); const t = desk.open({ ticketId: randomUUID(), orgRef: orgId, visitRef: bookingId, subjectRef: patientKey, source: "LOW_SCORE", at: now, byRef: "feedback" });
      await c.query("insert into complaints(org_id,id,booking_id,patient_key,source,state,opened_at,ack_due_at,resolve_due_at,history) values($1,$2,$3,$4,'LOW_SCORE','OPEN',$5,$6,$7,$8) on conflict (org_id,booking_id) do nothing", [orgId, t.ticketId, bookingId, patientKey, now, t.ackDueAt, t.resolveDueAt, JSON.stringify(t.history)]);
      complaintId = t.ticketId;
    }
    await audit(c, orgId, by, "FEEDBACK_RECEIVED", "booking", bookingId, { low, channel });
    return { responseId: id, low, complaintId };
  }
  async function myFeedback(p: Principal, bookingId: string, i: { answers?: unknown }) {
    requireRole(p, "PATIENT"); if (!p.patientKey) throw new DomainError("FORBIDDEN", "no patient identity");
    return db.tenant(p.orgId, async (c) => { await requireFeature(c, p.orgId, FLAG_FEEDBACK); return recordFeedback(c, p.orgId, p.userId, bookingId, p.patientKey!, i.answers, "PATIENT_APP"); });
  }
  async function staffFeedback(p: Principal, bookingId: string, i: { answers?: unknown }) {
    requirePermission(p, "radiology.register");
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, FLAG_FEEDBACK);
      const pk = (await c.query("select patient_key from bookings where id=$1", [bookingId])).rows[0]?.patient_key as string | undefined; if (!pk) throw new DomainError("NOT_FOUND", "visit");
      return recordFeedback(c, p.orgId, p.userId, bookingId, pk, i.answers, "STAFF");
    });
  }
  const feedbackSurvey = () => ({ surveyId: SURVEY.surveyId, version: SURVEY.version, questions: SURVEY.questions });
  const complaintView = (r: Record<string, any>, now: string) => ({ id: r.id, bookingId: r.booking_id, patientKey: r.patient_key, source: r.source, state: r.state, openedAt: iso(r.opened_at), ackDueAt: iso(r.ack_due_at), resolveDueAt: iso(r.resolve_due_at), reopenCount: r.reopen_count,
    overdue: (r.state === "OPEN" && Date.parse(now) > new Date(r.ack_due_at).getTime()) ? "ACK" : (["OPEN", "ACKNOWLEDGED"].includes(r.state) && Date.parse(now) > new Date(r.resolve_due_at).getTime()) ? "RESOLVE" : null, history: r.history });
  async function feedbackSummary(p: Principal) {
    requirePermission(p, "radiology.admin"); const now = d.now();
    return db.tenant(p.orgId, async (c) => {
      const scores = (await c.query("select nps from feedback_responses where org_id=$1 and nps is not null", [p.orgId])).rows.map((r) => r.nps as number);
      const ratings = (await c.query("select rating_id, provider_ref, average, count, distribution, dimensions, updated_at from provider_ratings where org_id=$1 order by provider_ref", [p.orgId])).rows
        .map((r) => ({ ratingId: r.rating_id, providerRef: r.provider_ref, average: Number(r.average), count: r.count, distribution: r.distribution, dimensions: r.dimensions, updatedAt: new Date(r.updated_at).toISOString() }));
      const lowScoreReviews = (await c.query("select review_ref, rating_id, received_at from rating_low_scores where org_id=$1 and status='OPEN' order by received_at desc limit 100", [p.orgId])).rows.map((r) => ({ reviewRef: r.review_ref, ratingId: r.rating_id, receivedAt: new Date(r.received_at).toISOString() }));
      return { publicRatings: ratings, lowScoreReviews, responses: scores.length, nps: feedback.nps(scores), complaints: (await c.query("select * from complaints where org_id=$1 order by opened_at desc limit 200", [p.orgId])).rows.map((r) => complaintView(r, now)) };
    });
  }
  /** The manager acknowledges, resolves (with what was done), closes or reopens a complaint; the engine's ComplaintDesk checks the move and the clocks. */
  async function moveComplaint(p: Principal, id: string, i: { to?: unknown; note?: unknown }) {
    requirePermission(p, "radiology.admin"); const now = d.now();
    if (!["ACKNOWLEDGED", "RESOLVED", "CLOSED", "OPEN"].includes(i.to as string)) throw bad("to must be ACKNOWLEDGED, RESOLVED, CLOSED or OPEN");
    return db.tenant(p.orgId, async (c) => {
      const r = (await c.query("select * from complaints where org_id=$1 and id=$2 for update", [p.orgId, id])).rows[0]; if (!r) throw new DomainError("NOT_FOUND", "complaint");
      const desk = new feedback.ComplaintDesk(SLA) as unknown as { tickets: Map<string, feedback.Ticket> }; // loads the stored ticket into the engine (its map is keyed by ticket id)
      const t: feedback.Ticket = { ticketId: r.id, orgRef: p.orgId, visitRef: r.booking_id, subjectRef: r.patient_key, source: r.source, state: r.state, openedAt: iso(r.opened_at)!, ackDueAt: iso(r.ack_due_at)!, resolveDueAt: iso(r.resolve_due_at)!, history: r.history, reopenCount: r.reopen_count };
      desk.tickets.set(r.id, t);
      let moved: feedback.Ticket;
      try { moved = (desk as unknown as feedback.ComplaintDesk).move(p.orgId, id, i.to as feedback.TicketState, now, p.userId, typeof i.note === "string" ? i.note : undefined); }
      catch (e) { throw new DomainError((e as { code?: string }).code ?? "INVALID_TRANSITION", (e as Error).message); }
      await c.query("update complaints set state=$3, resolve_due_at=$4, history=$5, reopen_count=$6 where org_id=$1 and id=$2", [p.orgId, id, moved.state, moved.resolveDueAt, JSON.stringify(moved.history), moved.reopenCount]);
      await audit(c, p.orgId, p.userId, `COMPLAINT_${moved.state}`, "complaint", id);
      return complaintView({ ...r, state: moved.state, resolve_due_at: moved.resolveDueAt, history: moved.history, reopen_count: moved.reopenCount }, now);
    });
  }
  /** contracts 1.63.0 POST /vertical/v1/surveys/{surveyRef}/responses: the answer from the shared Kiorex survey page; the same responseId replays. */
  async function recordSurveyResponse(orgId: string, surveyRef: string, r: { responseId: string; nps: number; comment?: string }) {
    return db.tenant(orgId, async (c) => {
      if (!(await featureOn(c, orgId, FLAG_FEEDBACK))) throw new DomainError("FEATURE_DISABLED", `${FLAG_FEEDBACK} is off for this organisation`);
      const inv = (await c.query("select * from survey_invitations where org_id=$1 and survey_ref=$2", [orgId, surveyRef])).rows[0]; if (!inv) throw new DomainError("NOT_FOUND", "survey");
      const prior = (await c.query("select id from feedback_responses where org_id=$1 and booking_id=$2", [orgId, inv.booking_id])).rows[0];
      if (prior) { if (prior.id === r.responseId) return { recorded: true, replayed: true }; throw new DomainError("ALREADY_ANSWERED", "this visit already has an answer"); }
      await recordFeedback(c, orgId, "kiorex-survey-page", inv.booking_id, inv.patient_key, { nps: r.nps, ...(r.comment ? { comment: r.comment.slice(0, 1000) } : {}) }, "PATIENT_APP", r.responseId);
      return { recorded: true, replayed: false };
    });
  }
  /** contracts 1.67.0 POST /vertical/v1/ratings: Kiorex's public rating for one of this centre's facilities (branch) or the centre itself; latest wins. */
  async function recordProviderRating(orgId: string, r: { eventId: string; ratingId: string; providerType: string; providerRef: string; average: number; count: number; distribution: Record<string, number>; dimensions: Record<string, number>; lowScoreReviewRef?: string; updatedAt: string }) {
    if (r.providerType !== "RADIOLOGY") throw new DomainError("INVALID_INPUT", "this centre only takes RADIOLOGY ratings");
    return db.tenant(orgId, async (c) => {
      if (!(await featureOn(c, orgId, FLAG_FEEDBACK))) throw new DomainError("FEATURE_DISABLED", `${FLAG_FEEDBACK} is off for this organisation`);
      if (r.providerRef !== orgId && !(await c.query("select 1 from branches where id=$1", [r.providerRef])).rowCount) throw new DomainError("NOT_FOUND", "provider");
      const fresh = await c.query("insert into provider_rating_events(org_id,event_id,received_at) values($1,$2,$3) on conflict do nothing", [orgId, r.eventId, d.now()]);
      if (!fresh.rowCount) return { recorded: false, ignored: "DUPLICATE" as const };
      const cur = (await c.query("select updated_at from provider_ratings where org_id=$1 and rating_id=$2 for update", [orgId, r.ratingId])).rows[0];
      if (cur && new Date(cur.updated_at).getTime() >= Date.parse(r.updatedAt)) return { recorded: false, ignored: "STALE" as const };
      await c.query(`insert into provider_ratings(org_id,rating_id,provider_ref,average,count,distribution,dimensions,updated_at,last_event_id) values($1,$2,$3,$4,$5,$6,$7,$8,$9)
        on conflict (org_id,rating_id) do update set provider_ref=excluded.provider_ref, average=excluded.average, count=excluded.count, distribution=excluded.distribution, dimensions=excluded.dimensions, updated_at=excluded.updated_at, last_event_id=excluded.last_event_id`,
        [orgId, r.ratingId, r.providerRef, r.average, r.count, JSON.stringify(r.distribution), JSON.stringify(r.dimensions), r.updatedAt, r.eventId]);
      // a new 1-2 star review: a quality task for the manager (opaque Kiorex review id only)
      if (r.lowScoreReviewRef) await c.query("insert into rating_low_scores(org_id,review_ref,rating_id,received_at) values($1,$2,$3,$4) on conflict do nothing", [orgId, r.lowScoreReviewRef, r.ratingId, d.now()]);
      await audit(c, orgId, "kiorex-reviews", "PROVIDER_RATING_UPDATED", "provider", r.providerRef, { average: r.average, count: r.count, lowScore: !!r.lowScoreReviewRef });
      return { recorded: true };
    });
  }
  return { recordProviderRating, recordSurveyResponse, setMessagingConsent, myMessagingConsent, addToWaitlist, listWaitlist, removeFromWaitlist, offerSlot, offerFreedSlot, answerSlotOffer, waitlistTick, myOffers,
    recallDueList, recallTick, recallStats, feedbackTick, myFeedback, staffFeedback, feedbackSurvey, feedbackSummary, moveComplaint };
}
