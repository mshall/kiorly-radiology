/**
 * KVF 1.11: provider replies to Kiorly patient reviews, from the product (kiorly-marketplace 3c397cce, tag "partner" of the Kiorly API: GET
 * /api/v1/vertical/reviews and PUT /api/v1/vertical/reviews/{id}/reply). Signed with the marketplace HMAC by the product's signer (KVF imports no
 * contracts code), with X-Kiorly-Org-Ref = the organisation the staff member acts for. One reply per review, editable (last write wins); Kiorly strips
 * personal data, refuses offensive wording (REPLY_NEEDS_REPHRASE) and audits every create and edit. Nothing about the patient is kept by the product:
 * the list is fetched for display only. Errors keep Kiorly's codes; messages never carry the review or reply text.
 */
import { DomainError } from "./errors.ts";

export interface KiorlyReview { id: string; providerType: string; providerRef: string; overall: number; dimensions: Record<string, number>; tags: string[]; comment: string | null; commentPending: boolean; author: string | null; createdAt: string; reply: { text: string; at: string } | null }
export interface ReviewPage { page: number; total: number; items: KiorlyReview[] }
export interface ReviewsClientConfig {
  /** Kiorly API origin, e.g. https://api.test.kiorly.com (no trailing slash). */
  baseUrl: string;
  /** Signs one request (the product passes @kiorly/contracts signKiorlyRequest with its client key and webhook secret); returns the headers. */
  sign(i: { method: string; path: string; body?: string }): Record<string, string>;
  fetch?: typeof fetch;
  timeoutMs?: number;
}
const CODES: Record<number, string> = { 401: "KIORLY_UNAUTHENTICATED", 403: "FORBIDDEN", 404: "REVIEW_NOT_FOUND", 409: "CONFLICT", 422: "INVALID_INPUT", 429: "RATE_LIMITED" };
const ID = /^[A-Za-z0-9_.:-]{1,128}$/;

export function reviewsClient(cfg: ReviewsClientConfig | null) {
  const need = () => { if (!cfg?.baseUrl) throw new DomainError("NOT_CONFIGURED", "replies to Kiorly reviews are not configured (KIORLY_API_URL)"); return cfg; };
  async function call<T>(method: "GET" | "PUT", pathAndQuery: string, orgRef: string, body?: unknown): Promise<T> {
    const c = need(); const raw = body === undefined ? undefined : JSON.stringify(body);
    const path = pathAndQuery.split("?")[0]!;
    const headers = { "content-type": "application/json", accept: "application/json", ...c.sign({ method, path, ...(raw ? { body: raw } : {}) }), "X-Kiorly-Org-Ref": orgRef };
    let res: Response;
    try { res = await (c.fetch ?? fetch)(`${c.baseUrl}${pathAndQuery}`, { method, headers, ...(raw ? { body: raw } : {}), signal: AbortSignal.timeout(c.timeoutMs ?? 10_000) }); }
    catch { throw new DomainError("KIORLY_UNAVAILABLE", "Kiorly could not be reached"); }
    const json = await res.json().catch(() => ({})) as Record<string, unknown>;
    if (res.ok) return json as T;
    const code = typeof json.code === "string" && /^[A-Z0-9_]{1,60}$/.test(json.code) ? json.code : CODES[res.status] ?? "KIORLY_UNAVAILABLE";
    const cats = Array.isArray(json.categories) ? (json.categories as unknown[]).filter((x): x is string => typeof x === "string").slice(0, 10) : undefined;
    throw new DomainError(code, `Kiorly answered ${res.status} (${code})`, cats ? { categories: cats } : undefined);
  }
  /** One page (20, newest first) of this organisation's reviews; `unreplied` lists only those without a reply. */
  async function listReviews(orgRef: string, q: { page?: number; unreplied?: boolean } = {}): Promise<ReviewPage> {
    const page = Number.isInteger(q.page) && (q.page as number) > 0 ? (q.page as number) : 1;
    const r = await call<ReviewPage>("GET", `/api/v1/vertical/reviews?page=${page}${q.unreplied ? "&unreplied=true" : ""}`, orgRef);
    return { page: Number(r.page ?? page), total: Number(r.total ?? 0), items: Array.isArray(r.items) ? r.items : [] };
  }
  /** Creates or replaces this organisation's reply to a review (1 to 1000 characters). */
  async function replyToReview(orgRef: string, reviewId: string, text: string): Promise<{ id: string; reply: { text: string; at: string } }> {
    if (!ID.test(reviewId)) throw new DomainError("INVALID_INPUT", "review id is not valid");
    const t = String(text ?? "").trim(); if (!t || t.length > 1000) throw new DomainError("INVALID_INPUT", "a reply is 1 to 1000 characters");
    return call("PUT", `/api/v1/vertical/reviews/${encodeURIComponent(reviewId)}/reply`, orgRef, { text: t });
  }
  return { listReviews, replyToReview };
}
