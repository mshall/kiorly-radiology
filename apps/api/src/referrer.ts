import { randomBytes, randomUUID } from "node:crypto";
import { requireRole } from "./auth.ts";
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
  const SESSION_SECONDS = 3600;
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
  // ---------------------------------------------------------------- referrer accounts through Kiorex Passport
  type SignIn = { code?: unknown; codeVerifier?: unknown; redirectUri?: unknown; nonce?: unknown };
  async function passportIdentity(i: SignIn) {
    if (!d.referrerPassport) throw new DomainError("NOT_CONFIGURED", "referrer sign-in through Kiorly Passport is not configured");
    for (const k of ["code", "codeVerifier", "redirectUri"] as const) if (typeof i[k] !== "string" || !(i[k] as string).length || (i[k] as string).length > 2000) throw new DomainError("INVALID_INPUT", `${k} is required`);
    const id = await d.referrerPassport.exchange({ code: i.code as string, codeVerifier: i.codeVerifier as string, redirectUri: i.redirectUri as string, ...(typeof i.nonce === "string" ? { nonce: i.nonce } : {}) })
      .catch(() => { throw new DomainError("PASSPORT_SIGN_IN_FAILED", "Kiorly Passport sign-in did not complete"); });
    if (!id.phoneVerified) throw new DomainError("PHONE_NOT_VERIFIED", "a verified phone number in Kiorly Passport is required");
    return id;
  }
  const session = (orgId: string, a: Record<string, any>) => ({ token: d.tokens.sign({ userId: `referrer:${a.id}`, orgId, role: "REFERRER", permissions: [], departmentIds: [], referrerRef: a.referrer_ref } as Principal, SESSION_SECONDS), expiresInSeconds: SESSION_SECONDS, referrerRef: a.referrer_ref as string, displayName: (a.display_name ?? null) as string | null });
  /** Public: a referrer who opened a valid link signs in with Passport; the account is bound to the link's referrer identity (once, per Passport subject). */
  async function claimReferrerAccount(orgId: string, linkId: string, secret: string, i: SignIn) {
    const { link } = await opened(orgId, linkId, secret);
    const id = await passportIdentity(i);
    return db.tenant(orgId, async (c) => {
      const cur = (await c.query("select * from referrer_accounts where org_id=$1 and passport_sub=$2", [orgId, id.sub])).rows[0];
      if (cur?.revoked_at) throw new DomainError("FORBIDDEN", "this referrer account was closed by the centre");
      if (cur && cur.referrer_ref !== link.referrerRef) throw new DomainError("REFERRER_MISMATCH", "this Passport account belongs to another referrer at this centre");
      const a = cur ?? (await c.query("insert into referrer_accounts(org_id,id,passport_sub,referrer_ref,display_name,phone,created_at) values($1,$2,$3,$4,$5,$6,$7) returning *", [orgId, randomUUID(), id.sub, link.referrerRef, id.name?.slice(0, 120) ?? null, id.phone, d.now()])).rows[0];
      await c.query("update referrer_accounts set last_sign_in_at=$3 where org_id=$1 and id=$2", [orgId, a.id, d.now()]);
      await audit(c, orgId, `referrer:${a.id}`, cur ? "REFERRER_SIGNED_IN" : "REFERRER_ACCOUNT_CLAIMED", "referral", link.referralId, { linkId });
      return session(orgId, a);
    });
  }
  /** Public: a returning referrer signs in with Passport (the account exists for this centre). */
  async function referrerSignIn(orgId: string, i: SignIn) {
    if (typeof orgId !== "string" || !/^[A-Za-z0-9_.:-]{1,80}$/.test(orgId)) throw new DomainError("NOT_FOUND", "account");
    const id = await passportIdentity(i);
    return db.tenant(orgId, async (c) => {
      const a = (await c.query("select * from referrer_accounts where org_id=$1 and passport_sub=$2 and revoked_at is null", [orgId, id.sub])).rows[0];
      if (!a) throw new DomainError("NOT_FOUND", "no referrer account for this Passport account at this centre; open a referral link first");
      await c.query("update referrer_accounts set last_sign_in_at=$3 where org_id=$1 and id=$2", [orgId, a.id, d.now()]);
      await audit(c, orgId, `referrer:${a.id}`, "REFERRER_SIGNED_IN", "referrer_account", a.id);
      return session(orgId, a);
    });
  }
  /** The referrals that name this referrer and still have an active link (the patient's consent); status and released results only. */
  async function activeReferrals(c: Tx, p: Principal) {
    const acct = (await c.query("select revoked_at from referrer_accounts where org_id=$1 and id=$2", [p.orgId, p.userId.replace(/^referrer:/, "")])).rows[0];
    if (!acct || acct.revoked_at) throw new DomainError("FORBIDDEN", "this referrer account is closed");
    const ids = (await c.query("select distinct referral_id from referrer_links where org_id=$1 and referrer_ref=$2 and revoked_at is null and expires_at > $3", [p.orgId, p.referrerRef, d.now()])).rows.map((r) => r.referral_id as string);
    const out: { referralId: string; view: ReturnType<typeof referrerView>; referral: Referral }[] = [];
    for (const id of ids) { const r = await derive(c, p.orgId, id).catch(() => null); if (r && r.referrerRef === p.referrerRef) out.push({ referralId: id, view: referrerView(r), referral: r }); }
    return out;
  }
  async function myReferrals(p: Principal) {
    requireRole(p, "REFERRER"); if (!p.referrerRef) throw new DomainError("FORBIDDEN", "no referrer identity");
    return db.tenant(p.orgId, async (c) => {
      if (!(await featureOn(c, p.orgId, FLAG_REFERRER))) throw new DomainError("FEATURE_DISABLED", `${FLAG_REFERRER} is off for this organisation`);
      return { referrals: (await activeReferrals(c, p)).map((x) => ({ referralId: x.referralId, state: x.view.state, receivedAt: x.view.receivedAt, ...(x.view.scheduledFor ? { scheduledFor: x.view.scheduledFor } : {}), timeline: x.view.timeline, results: x.view.results })) };
    });
  }
  async function myReferralReport(p: Principal, referralId: string, reportId: string) {
    requireRole(p, "REFERRER"); if (!p.referrerRef) throw new DomainError("FORBIDDEN", "no referrer identity");
    const ok = await db.tenant(p.orgId, async (c) => (await activeReferrals(c, p)).some((x) => x.referralId === referralId && x.referral.releasedResults.some((r) => r.resultRef === reportId)));
    if (!ok) throw new DomainError("NOT_FOUND", "report");
    return { document: await x.releasedReportDocument(p.orgId, reportId, p.userId) };
  }
  async function listReferrerAccounts(p: Principal) {
    requirePermission(p, "radiology.register");
    return db.tenant(p.orgId, async (c) => ({ accounts: (await c.query("select id, referrer_ref, display_name, created_at, last_sign_in_at, revoked_at from referrer_accounts where org_id=$1 order by created_at desc limit 500", [p.orgId])).rows }));
  }
  async function revokeReferrerAccount(p: Principal, accountId: string) {
    requirePermission(p, "radiology.register");
    return db.tenant(p.orgId, async (c) => {
      const u = await c.query("update referrer_accounts set revoked_at=$3, revoked_by=$4 where org_id=$1 and id=$2 and revoked_at is null returning id", [p.orgId, accountId, d.now(), p.userId]);
      if (!u.rowCount) throw new DomainError("NOT_FOUND", "open referrer account");
      await audit(c, p.orgId, p.userId, "REFERRER_ACCOUNT_REVOKED", "referrer_account", accountId); return { accountId, revoked: true };
    });
  }
  async function referrerConfig() { return { passport: d.referrerPassport ? await d.referrerPassport.publicConfig() : { enabled: false, reason: "NOT_CONFIGURED" } }; }
  return { issueReferrerPortalLink, revokeReferrerPortalLink, openReferrerPortal, referrerPortalReport, claimReferrerAccount, referrerSignIn, myReferrals, myReferralReport, listReferrerAccounts, revokeReferrerAccount, referrerConfig };
}
