// KVF 1.11 Kiorly review replies client: signed GET and PUT with the organisation header, page and unreplied query, reply bounds, Kiorly's codes kept
// (REPLY_NEEDS_REPHRASE with its categories, REVIEW_NOT_FOUND, PARTNER_ORG_MISMATCH), unreachable and unconfigured fail cleanly, no text in messages.
import test from "node:test";
import assert from "node:assert/strict";
import { reviewsClient } from "../src/index.ts";

const seen: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
let answer: { status: number; body: unknown } = { status: 200, body: {} };
const fake = (async (url: string, init: any) => { seen.push({ url, method: init.method, headers: init.headers, body: init.body }); return new Response(JSON.stringify(answer.body), { status: answer.status }); }) as typeof fetch;
const c = reviewsClient({ baseUrl: "https://kx.test", sign: ({ method, path }) => ({ "X-Kiorly-Client-Key": "kx_rad", "X-Kiorly-Signature": `sig:${method}:${path}` }), fetch: fake });

test("list: signed GET with the organisation, page and unreplied; reply: signed PUT with the text", async () => {
  answer = { status: 200, body: { page: 2, total: 21, items: [{ id: "rv_1", providerType: "RADIOLOGY", providerRef: "b1", overall: 2, dimensions: { waiting: 1 }, tags: ["long_wait"], comment: "Long wait", commentPending: false, author: "Sara M.", createdAt: "2027-01-12T10:00:00Z", reply: null }] } };
  const p = await c.listReviews("org_a", { page: 2, unreplied: true }); assert.equal(p.total, 21); assert.equal(p.items[0]!.id, "rv_1");
  assert.equal(seen[0]!.url, "https://kx.test/api/v1/vertical/reviews?page=2&unreplied=true"); assert.equal(seen[0]!.headers["X-Kiorly-Org-Ref"], "org_a"); assert.equal(seen[0]!.headers["X-Kiorly-Signature"], "sig:GET:/api/v1/vertical/reviews", "the signature covers the path without the query");
  answer = { status: 200, body: { id: "rv_1", reply: { text: "Sorry for the wait; we added a second scanner slot.", at: "2027-01-13T09:00:00Z" } } };
  const r = await c.replyToReview("org_a", "rv_1", "  Sorry for the wait; we added a second scanner slot.  "); assert.equal(r.reply.at, "2027-01-13T09:00:00Z");
  assert.equal(seen[1]!.method, "PUT"); assert.deepEqual(JSON.parse(seen[1]!.body!), { text: "Sorry for the wait; we added a second scanner slot." });
});
test("errors keep Kiorly's codes and never echo text; bounds, unreachable and unconfigured", async () => {
  answer = { status: 422, body: { code: "REPLY_NEEDS_REPHRASE", categories: ["insult"], message: "contains: the offending words" } };
  await assert.rejects(c.replyToReview("org_a", "rv_1", "rude words"), (e: any) => e.code === "REPLY_NEEDS_REPHRASE" && e.details.categories[0] === "insult" && !/offending|rude/.test(e.message));
  answer = { status: 404, body: { code: "REVIEW_NOT_FOUND" } }; await assert.rejects(c.replyToReview("org_a", "rv_x", "thanks"), (e: any) => e.code === "REVIEW_NOT_FOUND");
  answer = { status: 403, body: { code: "PARTNER_ORG_MISMATCH" } }; await assert.rejects(c.listReviews("org_b"), (e: any) => e.code === "PARTNER_ORG_MISMATCH");
  await assert.rejects(c.replyToReview("org_a", "rv_1", "x".repeat(1001)), (e: any) => e.code === "INVALID_INPUT");
  await assert.rejects(c.replyToReview("org_a", "../admin", "thanks"), (e: any) => e.code === "INVALID_INPUT");
  const down = reviewsClient({ baseUrl: "https://kx.test", sign: () => ({}), fetch: (async () => { throw new Error("ECONNREFUSED secret-host"); }) as never });
  await assert.rejects(down.listReviews("org_a"), (e: any) => e.code === "KIOREX_UNAVAILABLE" && !/secret-host/.test(e.message));
  await assert.rejects(reviewsClient(null).listReviews("org_a"), (e: any) => e.code === "NOT_CONFIGURED");
});
