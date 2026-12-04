import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission, requireRole } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Tx } from "./db.ts";
import type { Deps } from "./deps.ts";
import { featureOn } from "./pacs-integration.ts";

/**
 * R11 exam preparation (fasting, contrast, clothing): the centre writes the instructions once per service or per modality, in Arabic and English, and they
 * are shown on the booking to staff and to the patient in their app. The day-before appointment reminder deep-links to the booking, so it carries them.
 * Where the centre wants them earlier (e.g. 48 hours before a contrast study), an extra prep notice is queued that many hours before, once per booking,
 * through the same notification port (hub template APPOINTMENT_REMINDER, deep link to the appointment; no prep text and no clinical data in the message).
 * The wording is the centre's own clinical content; nothing ships as default. radiology.prep_instructions ON by default.
 */
export const FLAG_PREP = "radiology.prep_instructions";
export interface PrepItem { serviceId?: string; modality?: string; en: string; ar: string; fastingHours?: number; sendHoursBefore?: number }
const MAX_TEXT = 2000;
export function checkPrepConfig(value: unknown): void {
  const items = (value as { items?: unknown })?.items;
  const bad = (m: string) => { throw new DomainError("INVALID_CONFIG", `prep instructions: ${m}`); };
  if (!Array.isArray(items) || items.length > 200) bad("{ items: [...] } with at most 200 entries");
  const seen = new Set<string>();
  for (const it of items as PrepItem[]) {
    if (!it || typeof it !== "object") bad("each entry is an object");
    if (!!it.serviceId === !!it.modality || (it.serviceId !== undefined && typeof it.serviceId !== "string") || (it.modality !== undefined && typeof it.modality !== "string")) bad("each entry names exactly one serviceId or modality");
    const k = it.serviceId ? `s:${it.serviceId}` : `m:${it.modality}`; if (seen.has(k)) bad(`${k.slice(2)} is listed twice`); seen.add(k);
    for (const l of ["en", "ar"] as const) if (typeof it[l] !== "string" || !it[l].trim() || it[l].length > MAX_TEXT) bad(`${l} text is required (1 to ${MAX_TEXT} characters)`);
    if (it.fastingHours !== undefined && (!Number.isInteger(it.fastingHours) || it.fastingHours < 0 || it.fastingHours > 24)) bad("fastingHours is 0 to 24");
    if (it.sendHoursBefore !== undefined && (!Number.isInteger(it.sendHoursBefore) || it.sendHoursBefore < 24 || it.sendHoursBefore > 96)) bad("sendHoursBefore is 24 to 96");
  }
}
async function items(c: Tx, orgId: string): Promise<PrepItem[]> {
  const v = (await c.query("select value from config_versions where org_id=$1 and key='prep_instructions' order by version desc limit 1", [orgId])).rows[0]?.value as { items?: PrepItem[] } | undefined;
  return v?.items ?? [];
}
/** The instructions for a booking: the service's own first, else its modality's; null when none are written or the feature is off. */
export async function prepFor(c: Tx, orgId: string, b: { service_id: string; modality: string }) {
  if (!(await featureOn(c, orgId, FLAG_PREP))) return null;
  const all = await items(c, orgId); const it = all.find((x) => x.serviceId === b.service_id) ?? all.find((x) => x.modality === b.modality);
  return it ? { en: it.en, ar: it.ar, fastingHours: it.fastingHours ?? null, sendHoursBefore: it.sendHoursBefore ?? 24, source: it.serviceId ? "SERVICE" as const : "MODALITY" as const } : null;
}

export function prepApi(d: Deps) {
  const { db } = d;
  async function bookingPrep(p: Principal, bookingId: string) {
    requirePermission(p, "radiology.view");
    return db.tenant(p.orgId, async (c) => {
      const b = (await c.query("select id, service_id, modality, starts_at from bookings where id=$1", [bookingId])).rows[0]; if (!b) throw new DomainError("NOT_FOUND", "booking");
      return { bookingId, startsAt: b.starts_at ? new Date(b.starts_at).toISOString() : null, prep: await prepFor(c, p.orgId, b) };
    });
  }
  /** The patient's own booking only (another patient's booking answers NOT_FOUND). */
  async function patientBookingPrep(p: Principal, bookingId: string) {
    requireRole(p, "PATIENT"); if (!p.patientKey) throw new DomainError("FORBIDDEN", "no patient identity");
    return db.tenant(p.orgId, async (c) => {
      const b = (await c.query("select id, service_id, modality, starts_at, patient_key from bookings where id=$1", [bookingId])).rows[0];
      if (!b || b.patient_key !== p.patientKey) throw new DomainError("NOT_FOUND", "booking");
      await audit(c, p.orgId, p.userId, "PATIENT_PREP_READ", "booking", bookingId);
      return { bookingId, startsAt: b.starts_at ? new Date(b.starts_at).toISOString() : null, prep: await prepFor(c, p.orgId, b) };
    });
  }
  /** Early prep notices: confirmed bookings whose instructions ask for more than the day-before reminder, once each, when the window opens. */
  async function prepTick(): Promise<{ queued: number }> {
    const now = d.now(); let queued = 0;
    const rows = await db.system(async (c) => (await c.query("select id, org_id, patient_key, service_id, modality, starts_at from bookings where state='CONFIRMED' and starts_at > $1::timestamptz + interval '24 hours' and starts_at <= $1::timestamptz + interval '96 hours'", [now])).rows);
    for (const r of rows) await db.tenant(r.org_id, async (c) => {
      const prep = await prepFor(c, r.org_id, r); if (!prep || prep.sendHoursBefore <= 24) return;
      if (Date.parse(now) < new Date(r.starts_at).getTime() - prep.sendHoursBefore * 3_600_000) return;
      const x = await c.query("insert into notifications_log(org_id,idempotency_key,recipient,template,channel,data) values($1,$2,$3,'radiology_prep_instructions','PUSH',$4) on conflict (idempotency_key) do nothing", [r.org_id, `prep:${r.id}`, `pt-${r.patient_key}`, JSON.stringify({ bookingId: r.id })]);
      queued += x.rowCount ?? 0;
    });
    return { queued };
  }
  return { bookingPrep, patientBookingPrep, prepTick };
}
