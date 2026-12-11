// OB-29 credential events: the S12 register's changes go to Kiorex as ProviderCredentialStatusChanged (contracts 1.72.0+), only while the launch-locked
// radiology.credential_events is ON (a Kiorly administrator's act). OFF queues nothing. ON queues one contract-valid event per change in the same
// transaction, with opaque ids, kind, status, date and source only (no licence number, no issuer). No duplicate on a re-raised alert; SUSPENDED sends nothing.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import * as contracts from "@kiorex/contracts";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "ce" }); });
after(async () => { await w?.close(); });
const admin1 = () => ({ ...who.admin(S.orgId), userId: "admin-a" }), admin2 = () => ({ ...who.admin(S.orgId), userId: "admin-b" });
const add = (staffRef: string, kind: string, expiresOn: string) => w.app.addCredential(admin1(), { staffRef, kind, issuer: "Egyptian Medical Syndicate (synthetic)", number: `SECRET-NUMBER-${staffRef}`, issuedOn: "2024-01-01", expiresOn });
const events = async () => (await w.db.system((c) => c.query("select status, event from outbox where org_id=$1 and event->>'name'='ProviderCredentialStatusChanged' order by id", [S.orgId]))).rows;
const FLAGS = ["radiology.enabled", "radiology.marketplace", "radiology.credential_events"];

test("OFF by default: a verification queues no credential event; a centre admin cannot switch it on", async () => {
  const c = await add("rad-off", "PROFESSIONAL_LICENCE", "2030-01-01"); await w.app.verifyCredential(admin2(), c.credentialId);
  assert.equal((await events()).length, 0);
  await rejectsCode(w.app.setConfig(who.admin(S.orgId), "flags", { enabled: FLAGS, gateEvidence: Object.fromEntries(FLAGS.map((f) => [f, "self-declared"])) }, "try"), "FORBIDDEN");
});

test("ON: verified, revoked, expiring and expired each queue one contract-valid event with no licence number or issuer; suspended sends nothing; no duplicates", async () => {
  await w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: FLAGS, gateEvidence: Object.fromEntries(FLAGS.map((f) => [f, "FD-TEST: founder gate for this synthetic centre"])) }, "founder decision (synthetic)");
  const lic = await add("rad-1", "PROFESSIONAL_LICENCE", "2027-01-20"); await w.app.verifyCredential(admin2(), lic.credentialId);
  const cpr = await add("rad-2", "CPR_BLS", "2030-01-01"); await w.app.verifyCredential(admin2(), cpr.credentialId);
  await w.app.suspendCredential(admin1(), cpr.credentialId, "pending re-check");
  await w.app.revokeCredential(admin1(), cpr.credentialId, "withdrawn by the issuer");
  await w.app.credentialAlerts(admin1(), { raise: true }); // rad-1 expires in 10 days: an expiry warning
  await w.app.credentialAlerts(admin1(), { raise: true }); // raised again: nothing new
  w.clock.t = Date.parse("2027-01-25T08:00:00.000Z"); await w.app.credentialAlerts(admin1(), { raise: true }); // now expired
  const ev = await events();
  assert.deepEqual(ev.map((r) => r.event.payload.status), ["VERIFIED", "VERIFIED", "REVOKED", "EXPIRING", "EXPIRED"]);
  assert.ok(ev.every((r) => r.status === "PENDING"), "queued for Kiorly (connected centre)");
  for (const r of ev) {
    const d = r.event.payload; assert.equal(d.product, "RADIOLOGY"); assert.equal(d.subjectType, "PROFESSIONAL"); assert.match(d.evidenceId, /^rcred:/);
    const env = { eventId: r.event.eventId, type: "ProviderCredentialStatusChanged", aggregateType: "ProviderCredential", aggregateId: d.evidenceId, occurredAt: r.event.occurredAt, data: { ...d, aggregateType: "ProviderCredential", aggregateId: d.evidenceId } };
    assert.equal((contracts.validateEvent("ProviderCredentialStatusChanged", env) as { valid: boolean }).valid, true);
    const s = JSON.stringify(r.event); assert.ok(!s.includes("SECRET-NUMBER") && !s.includes("Syndicate"), "no licence number or issuer leaves the centre");
  }
  assert.equal(ev.find((r) => r.event.payload.subjectRef === "rad-2" && r.event.payload.status === "VERIFIED")!.event.payload.credentialKind, "OTHER", "CPR/BLS has no contract kind");
  assert.equal(ev.find((r) => r.event.payload.status === "EXPIRING")!.event.payload.validUntil, "2027-01-20", "the calendar day, not shifted");
});
