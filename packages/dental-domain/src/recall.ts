import { DomainError, applyEvent, newTracked } from "@kiorly/vertical-framework";
import type { ApplyOptions, MachineDef, Tracked } from "@kiorly/vertical-framework";

/** Recall (return visit) and reminders. Intervals are the organisation's choice; the defaults below are ordinary practice, not clinical advice. */
export type RecallKind = "CHECKUP" | "HYGIENE" | "PERIO_MAINTENANCE" | "ORTHO_REVIEW" | "POST_OP" | "PATIENT_REQUEST";
export const RECALL_KINDS: readonly RecallKind[] = ["CHECKUP", "HYGIENE", "PERIO_MAINTENANCE", "ORTHO_REVIEW", "POST_OP", "PATIENT_REQUEST"];
export const DEFAULT_RECALL_DAYS: Readonly<Record<RecallKind, number>> = { CHECKUP: 182, HYGIENE: 182, PERIO_MAINTENANCE: 91, ORTHO_REVIEW: 30, POST_OP: 7, PATIENT_REQUEST: 1 };
export type RecallState = "DUE" | "CONTACTED" | "BOOKED" | "COMPLETED" | "CANCELLED";
export type RecallEvent = "contact" | "book" | "complete" | "cancel" | "unbook";
export const RECALL_STATES: readonly RecallState[] = ["DUE", "CONTACTED", "BOOKED", "COMPLETED", "CANCELLED"];
export const recallMachine: MachineDef<RecallState, RecallEvent> = {
  name: "dental-recall", initial: "DUE", terminal: ["COMPLETED", "CANCELLED"],
  transitions: { DUE: { contact: "CONTACTED", book: "BOOKED", cancel: "CANCELLED" }, CONTACTED: { contact: "CONTACTED", book: "BOOKED", cancel: "CANCELLED" }, BOOKED: { complete: "COMPLETED", unbook: "DUE", cancel: "CANCELLED" } },
};
export interface Recall { id: string; patientRef: string; kind: RecallKind; dueOn: string; appointmentId?: string; contactAttempts: number; note?: string; state: Tracked<RecallState> }
export function dueDateAfter(from: string, kind: RecallKind, intervals: Partial<Record<RecallKind, number>> = {}): string {
  const days = intervals[kind] ?? DEFAULT_RECALL_DAYS[kind];
  if (!Number.isInteger(days) || days < 1 || days > 1100) throw new DomainError("BAD_REQUEST", "recall interval 1 to 1100 days");
  return new Date(Date.parse(from) + days * 86_400_000).toISOString().slice(0, 10);
}
export function openRecall(i: { id: string; patientRef: string; kind: RecallKind; dueOn: string; note?: string }): Recall {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.dueOn)) throw new DomainError("BAD_REQUEST", "dueOn is a date");
  return { id: i.id, patientRef: i.patientRef, kind: i.kind, dueOn: i.dueOn, contactAttempts: 0, ...(i.note ? { note: i.note.slice(0, 300) } : {}), state: newTracked(recallMachine, i.id) };
}
export function recallEvent(r: Recall, e: RecallEvent, o: ApplyOptions, appointmentId?: string): Recall {
  const n = applyEvent(recallMachine, r.state, e, o); if (n.replayed) return r;
  return { ...r, state: n.entity, contactAttempts: r.contactAttempts + (e === "contact" ? 1 : 0), ...(e === "book" && appointmentId ? { appointmentId } : {}), ...(e === "unbook" ? { appointmentId: undefined } : {}) };
}
export const isOverdue = (r: Recall, today: string) => (r.state.state === "DUE" || r.state.state === "CONTACTED") && r.dueOn < today;

export type Channel = "SMS" | "WHATSAPP" | "EMAIL" | "PUSH";
export type ReminderKind = "APPOINTMENT_24H" | "APPOINTMENT_2H" | "RECALL_DUE" | "PLAN_FOLLOW_UP" | "POST_OP_CHECK";
export interface ReminderPlan { kind: ReminderKind; at: string }
/** Reminder times for an appointment start: 24 hours and 2 hours before, skipping any time already in the past. */
export function appointmentReminders(start: string, now: string): ReminderPlan[] {
  const s = Date.parse(start); const out: ReminderPlan[] = [];
  for (const [kind, h] of [["APPOINTMENT_24H", 24], ["APPOINTMENT_2H", 2]] as const) { const t = s - h * 3_600_000; if (t > Date.parse(now)) out.push({ kind, at: new Date(t).toISOString() }); }
  return out;
}
/** Messages may only go to patients who opted in. A patient without a recorded opt-in is skipped, never messaged. */
export function mayMessage(profile: { messagingOptIn?: boolean } | undefined): boolean { return profile?.messagingOptIn === true; }
export const REMINDER_TEXT: Readonly<Record<ReminderKind, { en: string; ar: string }>> = {
  APPOINTMENT_24H: { en: "Reminder: you have a dental appointment tomorrow at {time}. Reply or call us to change it.", ar: "تذكير: لديك موعد أسنان غدا الساعة {time}. تواصل معنا لتغييره." },
  APPOINTMENT_2H: { en: "Reminder: your dental appointment is in 2 hours, at {time}.", ar: "تذكير: موعدك بعد ساعتين، الساعة {time}." },
  RECALL_DUE: { en: "It is time for your dental check-up. Contact us to book a visit.", ar: "حان موعد فحص أسنانك. تواصل معنا لحجز زيارة." },
  PLAN_FOLLOW_UP: { en: "Your treatment plan is waiting. Contact us to schedule your next visit.", ar: "خطة علاجك بانتظارك. تواصل معنا لتحديد الزيارة القادمة." },
  POST_OP_CHECK: { en: "How are you feeling after your treatment? Call us if you have pain, swelling or bleeding.", ar: "كيف حالك بعد العلاج؟ اتصل بنا إذا شعرت بألم أو تورم أو نزيف." },
};
