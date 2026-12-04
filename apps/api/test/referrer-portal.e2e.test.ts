// S21 referrer portal: a link only with the patient's consent; the referrer sees received, scheduled and seen, then the released report (and only a
// released one); wrong secret, other centre, revoked and expired links all answer NOT_FOUND; no patient name, no staff notes, no secret stored.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, fullFlow, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site; let T: Site; let f: any;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "rfp" }); T = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "rfq" }); f = await fullFlow(w, S, { hh: "09" }); });
after(async () => { await w?.close(); });

test("consent first; before release the referrer sees the visit but no report; after release the report opens", async () => {
  await rejectsCode(w.app.issueReferrerPortalLink(who.reception(S.orgId), f.refId, {}), "CONSENT_REQUIRED");
  await rejectsCode(w.app.issueReferrerPortalLink(who.reception(T.orgId), f.refId, { consentRef: "c-1" }), "NOT_FOUND");
  await rejectsCode(w.app.issueReferrerPortalLink(who.reception(S.orgId), f.refId, { consentRef: "c-1", days: 120 }), "INVALID_INPUT");
  const l = await w.app.issueReferrerPortalLink(who.reception(S.orgId), f.refId, { consentRef: "patient-consent-synthetic-1", days: 30 });
  const stored = (await w.db.system((c) => c.query("select secret_sha256 from referrer_links where link_id=$1", [l.linkId]))).rows[0].secret_sha256 as string;
  assert.notEqual(stored, l.secret); assert.match(stored, /^[0-9a-f]{64}$/);
  const v1 = await w.app.openReferrerPortal(S.orgId, l.linkId, l.secret);
  assert.equal(v1.state, "SEEN"); assert.deepEqual(v1.results, []); assert.ok(v1.scheduledFor);
  assert.ok(!JSON.stringify(v1).includes("Synthetic Patient") && !JSON.stringify(v1).includes(S.patientKey), "no name, no patient key");
  await rejectsCode(w.app.referrerPortalReport(S.orgId, l.linkId, l.secret, f.reportId), "NOT_FOUND");
  await w.app.releaseReport(f.rad, f.reportId);
  const v2 = await w.app.openReferrerPortal(S.orgId, l.linkId, l.secret); assert.equal(v2.state, "RESULT_RELEASED"); assert.equal(v2.results[0]!.resultRef, f.reportId);
  const doc: any = await w.app.referrerPortalReport(S.orgId, l.linkId, l.secret, f.reportId); assert.ok(doc.document);
});

test("wrong secret, other centre, revoked and expired links all look the same (NOT_FOUND)", async () => {
  const l = await w.app.issueReferrerPortalLink(who.reception(S.orgId), f.refId, { consentRef: "patient-consent-synthetic-2", days: 1 });
  // a wrong secret that is always different (replacing the last character by a fixed one matched the real secret 1 time in 64)
  await rejectsCode(w.app.openReferrerPortal(S.orgId, l.linkId, l.secret.slice(0, -1) + (l.secret.endsWith("A") ? "B" : "A")), "NOT_FOUND");
  await rejectsCode(w.app.openReferrerPortal(T.orgId, l.linkId, l.secret), "NOT_FOUND");
  const saved = w.clock.t; w.clock.t = Date.parse(w.now()) + 2 * 86_400_000; await rejectsCode(w.app.openReferrerPortal(S.orgId, l.linkId, l.secret), "NOT_FOUND"); w.clock.t = saved;
  await w.app.revokeReferrerPortalLink(who.reception(S.orgId), l.linkId); await rejectsCode(w.app.openReferrerPortal(S.orgId, l.linkId, l.secret), "NOT_FOUND");
});
