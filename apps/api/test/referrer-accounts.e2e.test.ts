// S21 referrer accounts through Kiorly Passport: a referrer who opened a consent-gated link signs in with Passport (verified phone) and is bound to their
// referrer identity at this centre; later sign-ins list their consented referrals and open released reports only; a revoked link hides the referral; a
// revoked account cannot sign in; a Passport account bound to one referrer cannot claim another's link; the session has no staff permissions.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, fullFlow, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

const ID: Record<string, { sub: string; phone: string | null; phoneVerified: boolean; name: string | null }> = {
  "code-a": { sub: "pp_ref_a", phone: "+201000000111", phoneVerified: true, name: "Dr Synthetic Referrer" },
  "code-b": { sub: "pp_ref_b", phone: "+201000000222", phoneVerified: true, name: "Someone Else" },
  "code-unverified": { sub: "pp_ref_c", phone: "+201000000333", phoneVerified: false, name: null },
};
let w: World; let S: Site; let f: any; let link: { linkId: string; secret: string } = { linkId: "", secret: "" };
const code = (c: string) => ({ code: c, codeVerifier: "v".repeat(43), redirectUri: "http://127.0.0.1/app/referrer.html", nonce: "n1" });
before(async () => {
  w = await createWorld(() => ({ referrerPassport: { async exchange(i: { code: string }) { const x = ID[i.code]; if (!x) throw new Error("bad code"); return x; }, async publicConfig() { return { enabled: true }; } } }) as never);
  S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "rfa" }); f = await fullFlow(w, S, { hh: "09" }); await w.app.releaseReport(f.rad, f.reportId);
  link = await w.app.issueReferrerPortalLink(who.reception(S.orgId), f.refId, { consentRef: "patient-consent-synthetic-acc", days: 30 });
});
after(async () => { await w?.close(); });

test("claim with a valid link and a verified Passport phone; the session lists only consented referrals and opens released reports", async () => {
  await rejectsCode(w.app.claimReferrerAccount(S.orgId, link.linkId, "wrong-secret", code("code-a")), "NOT_FOUND");
  await rejectsCode(w.app.claimReferrerAccount(S.orgId, link.linkId, link.secret, code("code-unverified")), "PHONE_NOT_VERIFIED");
  const s = await w.app.claimReferrerAccount(S.orgId, link.linkId, link.secret, code("code-a"));
  const p = w.tokens.verify(s.token); assert.equal(p.role, "REFERRER"); assert.deepEqual(p.permissions, []);
  const mine = await w.app.myReferrals(p); assert.equal(mine.referrals.length, 1); assert.equal(mine.referrals[0]!.state, "RESULT_RELEASED");
  const doc: any = await w.app.myReferralReport(p, f.refId, f.reportId); assert.ok(doc.document);
  await rejectsCode(w.app.myReferralReport(p, f.refId, "another-report"), "NOT_FOUND");
  await rejectsCode(w.app.listReferrerAccounts(p as never), "FORBIDDEN"); await rejectsCode(w.app.createBooking(p as never, {} as never), "FORBIDDEN");
  const again = await w.app.referrerSignIn(S.orgId, code("code-a")); assert.equal(again.referrerRef, s.referrerRef);
});

test("a Passport account bound to one referrer cannot claim another's link; a revoked link hides the referral; a revoked account cannot sign in", async () => {
  await w.app.claimReferrerAccount(S.orgId, link.linkId, link.secret, code("code-b"));
  await w.db.system((c) => c.query("update referrer_accounts set referrer_ref='another-doctor' where passport_sub='pp_ref_b'")); /* fixture: code-b is bound to another referrer */
  await rejectsCode(w.app.claimReferrerAccount(S.orgId, link.linkId, link.secret, code("code-b")), "REFERRER_MISMATCH");
  await rejectsCode(w.app.referrerSignIn(S.orgId, code("code-unknown")), "PASSPORT_SIGN_IN_FAILED");
  await w.app.revokeReferrerPortalLink(who.reception(S.orgId), link.linkId);
  const p = w.tokens.verify((await w.app.referrerSignIn(S.orgId, code("code-a"))).token);
  assert.deepEqual((await w.app.myReferrals(p)).referrals, [], "no active consented link: nothing shown");
  const acct = (await w.app.listReferrerAccounts(who.reception(S.orgId))).accounts.find((a: any) => a.display_name === "Dr Synthetic Referrer")!;
  await w.app.revokeReferrerAccount(who.reception(S.orgId), acct.id);
  await rejectsCode(w.app.referrerSignIn(S.orgId, code("code-a")), "NOT_FOUND"); await rejectsCode(w.app.myReferrals(p), "FORBIDDEN");
});
