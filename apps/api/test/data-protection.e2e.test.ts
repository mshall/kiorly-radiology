// S19 data protection (engines dataProtection): a request is recorded with a deadline (the centre's counsel policy, or a cautious default that says so),
// nothing is released before identity is verified, the access export is hashed, erasure only plans (holds and approved periods win; none approved = keep all),
// one extension with a reason, overdue is visible, retention review never deletes.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildSite, createWorld, fullFlow, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "dp" }); await fullFlow(w, S, { hh: "08" }); });
after(async () => { await w.close(); });
const adm = () => who.admin(S.orgId);

test("access request: default deadline flagged unverified until counsel's policy is set; export only after identity; parts hashed", async () => {
  const r = await w.app.receiveDataRequest(adm(), { patientKey: S.patientKey, kind: "ACCESS" });
  assert.equal(r.policySource, "DEFAULT_UNVERIFIED"); assert.equal(r.state, "RECEIVED");
  await rejectsCode(w.app.dataRequestExport(adm(), r.requestId), "IDENTITY_NOT_VERIFIED");
  await w.app.moveDataRequest(adm(), r.requestId, { to: "IDENTITY_VERIFIED", identityMethod: "national id seen at the desk" });
  await w.app.moveDataRequest(adm(), r.requestId, { to: "IN_PROGRESS" });
  const x = await w.app.dataRequestExport(adm(), r.requestId);
  assert.deepEqual(new Set(x.parts.map((p: any) => p.recordType)), new Set(["PATIENT", "BOOKINGS", "REPORT", "FORMS"]));
  for (const p of x.parts) { const m = x.manifest.parts.find((q: any) => q.recordId === p.recordId && q.recordType === p.recordType)!; assert.equal(m.sha256, createHash("sha256").update(Buffer.from(p.contentBase64, "base64")).digest("hex")); }
  assert.match(x.manifest.manifestSha256, /^[a-f0-9]{64}$/);
  const done = await w.app.moveDataRequest(adm(), r.requestId, { to: "FULFILLED", outcome: { fulfilled: ["PATIENT", "BOOKINGS", "REPORT", "FORMS"], withheld: [] } }); assert.equal(done.state, "FULFILLED");
});

test("counsel's policy sets the deadline; one extension with a reason; overdue shows; erasure keeps everything without approved periods and under a hold", async () => {
  await rejectsCode(w.app.setConfig(adm(), "dsr_policy", { market: "EG", responseDays: 0, extensionDays: 30 }, "bad"), "INVALID_CONFIG");
  await w.app.setConfig(adm(), "dsr_policy", { market: "EG", responseDays: 20, extensionDays: 20 }, "counsel opinion (synthetic)");
  const r = await w.app.receiveDataRequest(adm(), { patientKey: S.patientKey, kind: "ERASURE" });
  assert.equal(r.policySource, "CENTRE_POLICY"); assert.equal(r.dueOn, new Date(Date.parse(w.now()) + 20 * 86_400_000).toISOString().slice(0, 10));
  const ext = await w.app.moveDataRequest(adm(), r.requestId, { extendReason: "records held in two branches" }); assert.equal(ext.extended, true);
  await assert.rejects(w.app.moveDataRequest(adm(), r.requestId, { extendReason: "again" }));
  await w.app.moveDataRequest(adm(), r.requestId, { to: "IDENTITY_VERIFIED", identityMethod: "id" }); await w.app.moveDataRequest(adm(), r.requestId, { to: "IN_PROGRESS" });
  const plan = await w.app.erasurePlanFor(adm(), r.requestId);
  assert.equal(plan.erase.length, 0, "no counsel-approved period: nothing is erasable"); assert.ok(plan.keep.length > 0); assert.equal(plan.automaticDeletion, false);
  await rejectsCode(w.app.setConfig(adm(), "retention_rules", [{ market: "EG", recordType: "BOOKING", months: 1, from: "CREATED", basis: "x", approvedBy: "counsel" }], "too short"), "INVALID_CONFIG");
  await w.app.setConfig(adm(), "retention_rules", [{ market: "EG", recordType: "BOOKING", months: 12, from: "CREATED", basis: "synthetic", approvedBy: "counsel" }], "counsel");
  const hold = await w.app.placeLegalHold(adm(), { patientKey: S.patientKey, reason: "pending complaint" });
  w.clock.t += 400 * 86_400_000;
  const plan2 = await w.app.erasurePlanFor(adm(), r.requestId); assert.equal(plan2.erase.length, 0, "the legal hold wins");
  await w.app.releaseLegalHold(adm(), hold.holdId);
  const plan3 = await w.app.erasurePlanFor(adm(), r.requestId); assert.ok(plan3.erase.length >= 1, "bookings past the approved period may be erased"); assert.ok(plan3.keep.some((k: any) => k.recordType === "REPORT"));
  assert.ok((await w.app.listDataRequests(adm())).requests.some((x: any) => x.overdue));
  const rev = await w.app.retentionReview(adm()); assert.equal(rev.automaticDeletion, false); assert.equal(rev.approvedRules, 1);
  await rejectsCode(w.app.placeLegalHold(adm(), { reason: "x" }), "REASON_REQUIRED");
});
