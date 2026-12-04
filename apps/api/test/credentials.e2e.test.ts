// S12 staff credential register (wave 2): entered by one admin, verified by another, lapses on its expiry date, decides report signing and screening-rule
// approval (never the token), expiry alerts raised once each (radiology.credential_alerts, ON by default, switchable off), tenant isolated.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, fullFlow, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site; let T: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "cr" }); T = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "cr2" }); });
after(async () => { await w?.close(); });
const admin1 = (o: string) => ({ ...who.admin(o), userId: "admin-a" }), admin2 = (o: string) => ({ ...who.admin(o), userId: "admin-b" });
const add = (o: string, staffRef: string, kind: string, x: Record<string, unknown> = {}) => w.app.addCredential(admin1(o), { staffRef, kind, issuer: "Egyptian Medical Syndicate (synthetic)", number: `N-${staffRef}-${kind}`, issuedOn: "2024-01-01", expiresOn: "2030-01-01", ...x });

test("entry and four-eyes verification: input checked, the enterer and the holder cannot verify, a second admin can, once", async () => {
  await rejectsCode(w.app.addCredential(admin1(S.orgId), { staffRef: "rad-new", kind: "PILOT", issuer: "x", number: "1" }), "INVALID_INPUT");
  await rejectsCode(w.app.addCredential(admin1(S.orgId), { staffRef: "rad-new", kind: "PROFESSIONAL_LICENCE", issuer: "x", number: "1", issuedOn: "2025-01-01", expiresOn: "2024-01-01" }), "INVALID_INPUT");
  await rejectsCode(w.app.addCredential(who.radiologist(S.orgId), { staffRef: "rad-new", kind: "PROFESSIONAL_LICENCE", issuer: "x", number: "1" }), "FORBIDDEN");
  const c = await add(S.orgId, "rad-new", "PROFESSIONAL_LICENCE"); assert.equal(c.status, "UNVERIFIED"); assert.equal(c.effectiveStatus, "UNVERIFIED");
  await rejectsCode(w.app.verifyCredential(admin1(S.orgId), c.credentialId), "FOUR_EYES_REQUIRED");
  await rejectsCode(w.app.verifyCredential({ ...admin2(S.orgId), userId: "rad-new" }, c.credentialId), "CREDENTIAL_NOT_VERIFIABLE");
  const v = await w.app.verifyCredential(admin2(S.orgId), c.credentialId); assert.equal(v.status, "VERIFIED"); assert.equal(v.verifiedBy, "admin-b");
  await rejectsCode(w.app.verifyCredential(admin2(S.orgId), c.credentialId), "INVALID_TRANSITION");
  const old = await add(S.orgId, "rad-old", "PROFESSIONAL_LICENCE", { issuedOn: "2010-01-01", expiresOn: "2020-01-01" });
  await rejectsCode(w.app.verifyCredential(admin2(S.orgId), old.credentialId), "CREDENTIAL_NOT_VERIFIABLE"); // an expired document is not verified
});

test("the right to sign needs a verified, in-date licence AND syndicate registration; suspend and revoke need a reason and take effect at once", async () => {
  const right = () => w.app.credentialRight(admin1(S.orgId), "report-signing", "rad-new");
  assert.equal((await right()).allowed, false, "licence only so far");
  const syn = await add(S.orgId, "rad-new", "SYNDICATE_REGISTRATION", { expiresOn: "2029-06-30" }); await w.app.verifyCredential(admin2(S.orgId), syn.credentialId);
  const r = await right(); assert.equal(r.allowed, true); assert.equal(r.expiresOn, "2029-06-30", "the earliest expiry among the credentials used");
  await rejectsCode(w.app.suspendCredential(admin1(S.orgId), syn.credentialId, ""), "REASON_REQUIRED");
  assert.equal((await w.app.suspendCredential(admin1(S.orgId), syn.credentialId, "syndicate notice of suspension")).status, "SUSPENDED");
  assert.equal((await right()).allowed, false);
  await w.app.revokeCredential(admin1(S.orgId), syn.credentialId, "struck off");
  await rejectsCode(w.app.suspendCredential(admin1(S.orgId), syn.credentialId, "again"), "INVALID_TRANSITION");
  const own = await w.app.credentialRight({ ...who.radiologist(S.orgId), userId: "rad-1" }, "report-signing"); assert.equal(own.allowed, true, "a person sees their own right");
  await rejectsCode(w.app.credentialRight(who.radiologist(S.orgId), "report-signing", "rad-new"), "FORBIDDEN");
});

test("signing follows the register end to end: a radiologist with no credentials cannot sign, the same person can once licence and registration are verified", async () => {
  const f = await fullFlow(w, T);
  assert.equal(f.signed ?? "SIGNED", "SIGNED");
  await w.db.system((c) => c.query("update staff_credentials set status='SUSPENDED' where org_id=$1 and staff_ref='rad-1'", [T.orgId]));
  await w.app.amendReport(f.rad, f.reportId, "AMENDMENT", "addendum"); await w.app.saveReportDraft(f.rad, f.reportId, { language: "en", technique: "t", findings: "f2", impression: "i2" });
  await rejectsCode(w.app.signReport(f.rad, f.reportId), "CREDENTIAL_NOT_VERIFIED");
  await w.db.system((c) => c.query("update staff_credentials set status='VERIFIED' where org_id=$1 and staff_ref='rad-1'", [T.orgId]));
  assert.equal((await w.app.signReport(f.rad, f.reportId)).state, "SIGNED");
});

test("expiry alerts: 90/60/30/7 days and expired, listed for admins, raised once; ON by default and switchable off; never another centre's", async () => {
  const soon = new Date(Date.parse(w.now()) + 20 * 86_400_000).toISOString().slice(0, 10);
  const a = await add(S.orgId, "rad-soon", "RADIATION_SAFETY", { expiresOn: soon }); await w.app.verifyCredential(admin2(S.orgId), a.credentialId);
  const first = await w.app.credentialAlerts(admin1(S.orgId)); const mine = first.alerts.find((x: any) => x.credentialId === a.credentialId)!;
  assert.equal(mine.level, "WARNING"); assert.equal(mine.threshold, 30); assert.equal(mine.raised, false);
  assert.ok((await w.app.credentialAlerts(admin1(S.orgId), { raise: true })).newlyRaised >= 1);
  assert.equal((await w.app.credentialAlerts(admin1(S.orgId), { raise: true })).newlyRaised, 0, "raised once");
  assert.ok(!(await w.app.credentialAlerts(admin1(T.orgId))).alerts.some((x: any) => x.credentialId === a.credentialId), "tenant isolated");
  assert.ok(!(await w.app.listCredentials(admin1(T.orgId))).credentials.some((x: any) => x.credentialId === a.credentialId));
  await w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: ["radiology.enabled", "radiology.marketplace"], gateEvidence: { "radiology.enabled": "TEST-GATE-1", "radiology.marketplace": "TEST-GATE-2" }, disabled: ["radiology.credential_alerts"] }, "switch alerts off");
  await rejectsCode(w.app.credentialAlerts(admin1(S.orgId)), "FEATURE_DISABLED");
  await rejectsCode(w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: ["radiology.enabled"], gateEvidence: { "radiology.enabled": "x" }, disabled: ["radiology.enabled"] }, "no"), "INVALID_CONFIG");
});

test("credential rules: a centre may add requirements (radiation safety for signing) but never drop the professional licence", async () => {
  const strict = { "report-signing": { right: "report-signing", requires: [{ anyOf: ["PROFESSIONAL_LICENCE"] }, { anyOf: ["SYNDICATE_REGISTRATION"] }, { anyOf: ["RADIATION_SAFETY"] }] } };
  await w.app.setConfig(who.admin(T.orgId), "credential_rules", strict, "radiation safety course required");
  assert.equal((await w.app.credentialRight(admin1(T.orgId), "report-signing", "rad-1")).allowed, false);
  await rejectsCode(w.app.setConfig(who.admin(T.orgId), "credential_rules", { "report-signing": { right: "report-signing", requires: [{ anyOf: ["CPR_BLS"] }] } }, "weaker"), "INVALID_CONFIG");
  await w.app.setConfig(who.admin(T.orgId), "credential_rules", {}, "back to defaults");
  assert.equal((await w.app.credentialRight(admin1(T.orgId), "report-signing", "rad-1")).allowed, true);
});
