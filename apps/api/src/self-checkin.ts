import { checkinToken, readCheckinToken, DomainError as VfError } from "@kiorly/vertical-framework";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Deps } from "./deps.ts";
import { featureOn, flagOn, requireFeature } from "./pacs-integration.ts";

/**
 * S23 QR self check-in (Radiology side of the shared KVF `queue` module): the front desk (or the booking confirmation) gives the patient a signed code bound to
 * the organisation, branch and booking, valid until two hours after the appointment. Scanned at the door (kiosk or the patient's phone), it checks the
 * booking in under the centre's own rules (confirmed, from two hours before to one hour after the start) and, where the waiting-room queue is on, gives a
 * ticket. The public answer carries only the last four characters of the booking, the ticket label and the position: no name, no clinical data.
 * The code is a key to one check-in, never to records. radiology.self_checkin ON by default; needs RM_CHECKIN_SECRET (32+ characters), else NOT_CONFIGURED.
 */
export const FLAG_SELF_CHECKIN = "radiology.self_checkin";
const EARLY_MS = 2 * 3_600_000, LATE_MS = 3_600_000;
const conv = (e: unknown): never => { if (e instanceof VfError) throw new DomainError(e.code, e.message); throw e; };

export function selfCheckinApi(d: Deps, x: { bookingEvent: (p: Principal, id: string, ev: "check_in", key: string) => Promise<unknown>; queueJoin: (p: Principal, i: { bookingId: string }) => Promise<{ label: string; position: number | null }> }) {
  const { db } = d;
  const secret = () => { const s = d.checkinSecret ?? ""; if (s.length < 32) throw new DomainError("NOT_CONFIGURED", "self check-in needs RM_CHECKIN_SECRET (32 characters or more)"); return s; };
  async function issueCheckinCode(p: Principal, bookingId: string) {
    requirePermission(p, "radiology.register"); const s = secret();
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, FLAG_SELF_CHECKIN);
      const b = (await c.query("select id, branch_id, state, starts_at from bookings where id=$1", [bookingId])).rows[0]; if (!b) throw new DomainError("NOT_FOUND", "booking");
      if (b.state !== "CONFIRMED" || !b.starts_at) throw new DomainError("INVALID_TRANSITION", `a booking in state ${b.state} has no check-in code`);
      const expiresAt = new Date(new Date(b.starts_at).getTime() + 2 * 3_600_000).toISOString();
      if (Date.parse(expiresAt) <= Date.parse(d.now())) throw new DomainError("CHECKIN_EXPIRED", "this appointment is over");
      const code = (() => { try { return checkinToken(s, { orgRef: p.orgId, branchRef: b.branch_id, visitRef: bookingId, expiresAt }); } catch (e) { return conv(e); } })();
      await audit(c, p.orgId, p.userId, "CHECKIN_CODE_ISSUED", "booking", bookingId);
      return { code, branchId: b.branch_id, expiresAt };
    });
  }
  /** Public (no user token; rate limited by the caller). Repeating a scan after a successful check-in answers the same result. */
  async function selfCheckin(orgId: string, branchId: string, token: string) {
    const s = secret(); const now = d.now();
    const { visitRef } = (() => { try { return readCheckinToken(s, token, { orgRef: orgId, branchRef: branchId, now }); } catch (e) { return conv(e); } })();
    const sys: Principal = { userId: "self-checkin", orgId, role: "STAFF", permissions: ["radiology.register"], departmentIds: "*" } as Principal;
    const b = await db.tenant(orgId, async (c) => {
      if (!(await featureOn(c, orgId, FLAG_SELF_CHECKIN))) throw new DomainError("FEATURE_DISABLED", `${FLAG_SELF_CHECKIN} is off for this organisation`);
      const r = (await c.query("select id, branch_id, state, starts_at from bookings where id=$1", [visitRef])).rows[0];
      if (!r || r.branch_id !== branchId) throw new DomainError("CHECKIN_INVALID", "this check-in code is not valid");
      return { ...r, queueOn: await flagOn(c, orgId, "radiology.queue") };
    });
    const start = new Date(b.starts_at).getTime(), t = Date.parse(now);
    if (b.state === "CONFIRMED") {
      if (t < start - EARLY_MS) throw new DomainError("CHECKIN_TOO_EARLY", "check-in opens two hours before your appointment");
      if (t > start + LATE_MS) throw new DomainError("CHECKIN_TOO_LATE", "please see the front desk");
      await x.bookingEvent(sys, visitRef, "check_in", `self-checkin:${visitRef}`);
    } else if (b.state !== "CHECKED_IN") throw new DomainError("CHECKIN_INVALID", "this appointment cannot be checked in; please see the front desk");
    let ticket: { label: string; position: number | null } | null = null;
    if (b.queueOn) {
      ticket = await x.queueJoin(sys, { bookingId: visitRef }).catch(async (e) => {
        if ((e as DomainError).code !== "DUPLICATE") throw e;
        return db.tenant(orgId, async (c) => { const q = (await c.query("select modality, seq from queue_tickets where org_id=$1 and booking_id=$2 order by joined_at desc limit 1", [orgId, visitRef])).rows[0]; return q ? { label: `${String(q.modality ?? "X").slice(0, 1).toUpperCase()}-${String(q.seq).padStart(3, "0")}`, position: null } : null; });
      });
    }
    return { checkedIn: true, ref: visitRef.slice(-4), ticket };
  }
  return { issueCheckinCode, selfCheckin };
}
