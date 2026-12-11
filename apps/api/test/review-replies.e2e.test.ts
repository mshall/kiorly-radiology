// S08 replies to Kiorex reviews from Radiology: the manager's list and reply go to Kiorex signed with the real marketplace HMAC (verified here with
// contracts verifyKiorlyRequest) for this centre (X-Kiorly-Org-Ref); a reply is audited locally by review id only; Kiorex's refusals keep their codes;
// staff without radiology.admin are refused; unconfigured is NOT_CONFIGURED.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { verifyKiorlyRequest } from "@kiorex/contracts";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let S_BRANCH = ""; const BRANCH = () => S_BRANCH;
const SECRET = "kiorex-webhook-secret-0123456789abc"; let w: World; let S: Site; const calls: { path: string; org: string; ok: boolean; body?: string }[] = [];
const fake = (async (url: string, init: any) => {
  const u = new URL(url); const ok = verifyKiorlyRequest({ headers: init.headers, method: init.method, path: u.pathname, ...(init.body ? { body: init.body } : {}), secret: SECRET }).ok;
  calls.push({ path: u.pathname + u.search, org: init.headers["X-Kiorly-Org-Ref"], ok, body: init.body });
  if (!ok) return new Response(JSON.stringify({ code: "UNAUTHENTICATED" }), { status: 401 });
  if (init.method === "GET") return new Response(JSON.stringify({ page: 1, total: 1, items: [{ id: "rv_other", providerType: "RADIOLOGY", providerRef: "another-centres-branch", overall: 5, dimensions: {}, tags: [], comment: null, commentPending: false, author: null, createdAt: "2027-01-12T09:00:00Z", reply: null }, { id: "rv_1", providerType: "RADIOLOGY", providerRef: BRANCH(), overall: 2, dimensions: { waiting: 1 }, tags: ["long_wait"], comment: "Long wait", commentPending: false, author: "Sara M.", createdAt: "2027-01-12T10:00:00Z", reply: null }] }));
  const text = JSON.parse(init.body).text as string;
  if (/stupid/i.test(text)) return new Response(JSON.stringify({ code: "REPLY_NEEDS_REPHRASE", categories: ["insult"] }), { status: 422 });
  return new Response(JSON.stringify({ id: "rv_1", reply: { text, at: "2027-01-13T09:00:00Z" } }));
}) as typeof fetch;
before(async () => { w = await createWorld(() => ({ kiorexReviews: { baseUrl: "https://api.kiorex.test", clientKey: "kx_rad_webhook", secret: SECRET, fetch: fake } }) as never); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "rvw" }); S_BRANCH = S.branchId; });
after(async () => { await w?.close(); });

test("the manager lists and replies, signed for this centre; the reply is audited by review id only; Kiorly refusals keep their codes", async () => {
  const list = await w.app.centreReviews(who.admin(S.orgId), { unreplied: "true" }); assert.deepEqual(list.items.map((x: any) => x.id), ["rv_1"], "another centre's review is never shown"); assert.equal((list as any).otherCentresHidden, 1);
  await rejectsCode(w.app.replyToCentreReview(who.admin(S.orgId), "rv_other", { text: "thanks" }), "REVIEW_NOT_FOUND"); calls.length = 0;
  
  const r = await w.app.replyToCentreReview(who.admin(S.orgId), "rv_1", { text: "Sorry for the wait; we have added a second ultrasound slot." }); assert.equal(r.reply.at, "2027-01-13T09:00:00Z");
  assert.ok(calls.every((c) => c.ok && c.org === S.orgId), "every call carries a valid marketplace signature for this centre"); assert.equal(calls.at(-1)!.path, "/api/v1/vertical/reviews/rv_1/reply");
  const a = (await w.db.system((c) => c.query("select action, entity_id, detail from audit_log where org_id=$1 and action='REVIEW_REPLIED'", [S.orgId]))).rows[0];
  assert.equal(a.entity_id, "rv_1"); assert.ok(!JSON.stringify(a).includes("second ultrasound"), "the reply text is not stored here");
  await rejectsCode(w.app.replyToCentreReview(who.admin(S.orgId), "rv_1", { text: "you are stupid" }), "REPLY_NEEDS_REPHRASE");
  await rejectsCode(w.app.centreReviews(who.reception(S.orgId)), "FORBIDDEN");
  const w2 = await createWorld(); try { const s2 = await buildSite(w2, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "rvn" }); assert.equal((await w2.app.centreReviews(who.admin(s2.orgId)) as any).configured, false); await rejectsCode(w2.app.replyToCentreReview(who.admin(s2.orgId), "rv_1", { text: "thanks" }), "NOT_CONFIGURED"); } finally { await w2.close(); }
});
