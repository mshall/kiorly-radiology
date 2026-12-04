import { signKiorlyRequest } from "@kiorex/contracts";
import { DomainError as VfError, reviewsClient } from "@kiorly/vertical-framework";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Deps } from "./deps.ts";
import { requireFeature } from "./pacs-integration.ts";

/**
 * S08 provider replies: the centre's manager reads the patients' Kiorex reviews of this centre and replies from Radiology (KVF 1.11 reviewsClient over the
 * Kiorex partner API, signed with the centre's Kiorex client key and webhook secret, X-Kiorly-Org-Ref = the centre). The list is shown, never stored
 * here; each reply is audited locally by review id only (Kiorex audits the text). radiology.feedback must be on.
 */
const conv = (e: unknown): never => { if (e instanceof VfError) throw Object.assign(new DomainError(e.code as never, e.message), e.details ? { details: e.details } : {}); throw e; };

export function reviewsApi(d: Deps) {
  const { db } = d;
  const k = d.kiorexReviews;
  const client = reviewsClient(k ? { baseUrl: k.baseUrl.replace(/\/+$/, ""), ...(k.fetch ? { fetch: k.fetch } : {}),
    sign: ({ method, path, body }) => signKiorlyRequest({ clientKey: k.clientKey, clientSecret: k.secret, method, path, ...(body ? { body } : {}) }).headers as Record<string, string> } : null);
  /** Defence in depth (one Kiorex client key serves every centre of this deployment): only reviews of this centre's own facilities are shown or answered. */
  const ownRefs = (orgId: string) => db.tenant(orgId, async (c) => new Set([orgId, ...(await c.query("select id from branches")).rows.map((r) => r.id as string)]));
  async function centreReviews(p: Principal, q: { page?: unknown; unreplied?: unknown } = {}) {
    requirePermission(p, "radiology.admin");
    await db.tenant(p.orgId, (c) => requireFeature(c, p.orgId, "radiology.feedback"));
    if (!k) return { page: 1, total: 0, items: [], configured: false }; // not configured on this deployment: an answer for the screen, not an error
    const own = await ownRefs(p.orgId);
    const r = await client.listReviews(p.orgId, { page: Number(q.page ?? 1), unreplied: q.unreplied === true || q.unreplied === "true" }).catch(conv);
    const items = r.items.filter((x) => own.has(x.providerRef));
    return { ...r, items, ...(items.length !== r.items.length ? { otherCentresHidden: r.items.length - items.length } : {}) };
  }
  /** A reply only to a review of this centre's own facilities (found in its list; at most 10 pages are looked through). */
  async function ensureOwnReview(orgId: string, reviewId: string) {
    const own = await ownRefs(orgId);
    for (let page = 1; page <= 10; page++) {
      const r = await client.listReviews(orgId, { page }).catch(conv);
      const hit = r.items.find((x) => x.id === reviewId); if (hit) { if (!own.has(hit.providerRef)) break; return; }
      if (page * 20 >= r.total || !r.items.length) break;
    }
    throw new DomainError("REVIEW_NOT_FOUND", "no review of this centre has that id");
  }
  async function replyToCentreReview(p: Principal, reviewId: string, i: { text?: unknown }) {
    requirePermission(p, "radiology.admin");
    await db.tenant(p.orgId, (c) => requireFeature(c, p.orgId, "radiology.feedback"));
    await ensureOwnReview(p.orgId, reviewId);
    const r = await client.replyToReview(p.orgId, reviewId, String(i.text ?? "")).catch(conv);
    await db.tenant(p.orgId, (c) => audit(c, p.orgId, p.userId, "REVIEW_REPLIED", "kiorex_review", reviewId, { length: r.reply.text.length }));
    return r;
  }
  return { centreReviews, replyToCentreReview };
}
