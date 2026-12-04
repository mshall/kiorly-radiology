import { randomBytes, randomUUID } from "node:crypto";
import { DomainError as VfError, issueReferrerLink, moveReferral, openReferrerLink, receiveReferral, referrerView, releaseResult, revokeReferrerLink } from "@kiorly/vertical-framework";
import type { Referral, ReferrerLink } from "@kiorly/vertical-framework";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Tx } from "./db.ts";
import type { Deps } from "./deps.ts";
import { featureOn, requireFeature } from "./pacs-integration.ts";

/**
 * S21 referrer portal (Radiology side of KVF `referrals`): the referring doctor follows the referral they sent (received, booked, seen, report released)
 * and reads the released report, through a link the centre issues only with the patient's recorded consent (1 to 90 days, revocable, only the secret's
 * SHA-256 stored, constant-time check). The view has no staff notes, no patient name and no unreleased content. The referral timeline is derived from
 * Radiology's own records (claim, booking, acquisition, release). Referrer accounts through Passport are a later step (the link is the credential).
 * radiology.referrer_portal ON by default.
 */
export const FLAG_REFERRER = "radiology.referrer_portal";
const conv = (e: unknown): never => { if (e instanceof VfError) throw new DomainError(e.code === "LINK_NOT_ACTIVE" ? "NOT_FOUND" : e.code, e.message); throw e; };
const iso = (v: unknown) => new Date(v as string).toISOString();

type Doc = (orgId: string, reportId: string, actor: string) => Promise<unknown>;
export function referrerApi(d: Deps, x: { releasedReportDocument: Doc }) {
  const { db } = d;
  /** Rebuilds the KVF referral from Radiology's records, so the referrer sees exactly what happened. */
  async function derive(c: Tx, orgId: string, referralId: string): Promise<Referral> {
    const r = (await c.query("select id, record, created_at, claimed_org_id from referrals where id=$1", [referralId])).rows[0];
    if (!r || r.claimed_org_id !== orgId) throw new DomainError("NOT_FOUND", "referral");
    const doc = r.record.document; const sys = "radiology";
    let ref = receiveReferral({ referralId, orgRef: orgId, patientRef: doc.patientKey, referrerRef: doc.referrer?.practitionerId ?? "unknown", reason: String(doc.clinicalIndication ?? "referral").slice(0, 2000) || "referral", at: iso(r.created_at) });
    ref = moveReferral(ref, "ACCEPTED", { at: r.record.claim?.at ?? iso(r.created_at), by: sys });
    const b = (await c.query("select id, state, starts_at from bookings where referral_id=$1 and state not in ('CANCELLED','REJECTED','RESCHEDULED') order by created_at desc limit 1", [referralId])).rows[0];
    if (b?.starts_at) ref = moveReferral(ref, "SCHEDULED", { at: iso(b.starts_at), by: sys, scheduledFor: iso(b.starts_at) });
    const ex = b ? (await c.query("select id, modality, state, history from exams where booking_id=$1", [b.id])).rows[0] : undefined;
    const seenStates = ["ACQUIRED", "IMAGES_RECEIVED", "QC_PASSED", "QC_FAILED", "STUDY_HOLD", "TRANSFER_FAILED", "INCOMPLETE", "REPEAT_REQUIRED"];
    const released = ex ? (await c.query("select distinct on (v.report_id) v.report_id, v.data->'seal'->>'signedAt' signed_at from report_versions v join reports rp on rp.id=v.report_id where rp.exam_id=$1 and v.state='RELEASED' order by v.report_id, v.version_no desc", [ex.id])).rows : [];
    if (ref.state === "SCHEDULED" && ex && (seenStates.includes(ex.state) || released.length)) ref = moveReferral(ref, "SEEN", { at: d.now(), by: sys });
    for (const v of released) ref = releaseResult(ref, { resultRef: v.report_id, title: `${ex!.modality} report`, at: v.signed_at ? iso(v.signed_at) : d.now(), by: sys });
    return ref;
  }
  const linkOf = (r: Record<string, any>): ReferrerLink => ({ linkId: r.link_id, referralId: r.referral_id, referrerRef: r.referrer_ref, secretSha256: r.secret_sha256, expiresAt: iso(r.expires_at), ...(r.revoked_at ? { revokedAt: iso(r.revoked_at) } : {}), consentRef: r.consent_ref });

  async function issueReferrerPortalLink(p: Principal, referralId: string, i: { days?: unknown; consentRef?: unknown }) {
    requirePermission(p, "radiology.register");
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, FLAG_REFERRER);
      const ref = await derive(c, p.orgId, referralId);
      const secret = randomBytes(32).toString("base64url"); const linkId = randomUUID();
      const link = (() => { try { return issueReferrerLink(ref, { linkId, secret, days: Number(i.days ?? 30), now: d.now(), consentRef: typeof i.consentRef === "string" ? i.consentRef.trim() : "" }); } catch (e) { return conv(e); } })();
      await c.query("insert into referrer_links(org_id,link_id,referral_id,referrer_ref,secret_sha256,expires_at,consent_ref,created_by,created_at) values($1,$2,$3,$4,$5,$6,$7,$8,$9)", [p.orgId, linkId, referralId, link.referrerRef, link.secretSha256, link.expiresAt, link.consentRef, p.userId, d.now()]);
      await audit(c, p.orgId, p.userId, "REFERRER_LINK_ISSUED", "referral", referralId, { linkId, expiresAt: link.expiresAt });
      // given once: the secret goes in the URL fragment of the referrer page (never in a server log)
      return { linkId, secret, expiresAt: link.expiresAt, referrerRef: link.referrerRef };
    });
  }
  async function revokeReferrerPortalLink(p: Principal, linkId: string) {
    requirePermission(p, "radiology.register");
    return db.tenant(p.orgId, async (c) => {
      const r = (await c.query("select * from referrer_links where org_id=$1 and link_id=$2 for update", [p.orgId, linkId])).rows[0]; if (!r) throw new DomainError("NOT_FOUND", "link");
      const l = revokeReferrerLink(linkOf(r), d.now());
      await c.query("update referrer_links set revoked_at=$3 where org_id=$1 and link_id=$2", [p.orgId, linkId, l.revokedAt]);
      await audit(c, p.orgId, p.userId, "REFERRER_LINK_REVOKED", "referral", r.referral_id, { linkId }); return { linkId, revokedAt: l.revokedAt };
    });
  }
  async function opened(orgId: string, linkId: string, secret: string) {
    if (typeof orgId !== "string" || !orgId || typeof linkId !== "string" || !/^[0-9a-f-]{36}$/.test(linkId)) throw new DomainError("NOT_FOUND", "link");
    return db.tenant(orgId, async (c) => {
      if (!(await featureOn(c, orgId, FLAG_REFERRER))) throw new DomainError("NOT_FOUND", "link");
      const r = (await c.query("select * from referrer_links where org_id=$1 and link_id=$2", [orgId, linkId])).rows[0];
      const l = (() => { try { return openReferrerLink(r ? linkOf(r) : undefined, String(secret ?? ""), d.now()); } catch (e) { return conv(e); } })();
      await c.query("update referrer_links set open_count=open_count+1, last_open_at=$3 where org_id=$1 and link_id=$2", [orgId, linkId, d.now()]);
      return { link: l, referral: await derive(c, orgId, l.referralId) };
    });
  }
  /** Public (rate limited by the caller): status, timeline and released results only. */
  async function openReferrerPortal(orgId: string, linkId: string, secret: string) {
    const { referral } = await opened(orgId, linkId, secret);
    const v = referrerView(referral);
    return { state: v.state, receivedAt: v.receivedAt, ...(v.scheduledFor ? { scheduledFor: v.scheduledFor } : {}), timeline: v.timeline, results: v.results };
  }
  async function referrerPortalReport(orgId: string, linkId: string, secret: string, reportId: string) {
    const { referral } = await opened(orgId, linkId, secret);
    if (!referral.releasedResults.some((r) => r.resultRef === reportId)) throw new DomainError("NOT_FOUND", "report");
    return { document: await x.releasedReportDocument(orgId, reportId, `referrer-link:${linkId}`) };
  }
  return { issueReferrerPortalLink, revokeReferrerPortalLink, openReferrerPortal, referrerPortalReport };
}
