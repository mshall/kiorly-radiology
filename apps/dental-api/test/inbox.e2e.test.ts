// E46 inbound side for Dental on the shared engine (same semantics as Radiology): gates, dedupe, consent revocation consumer, dead letter, audited replay,
// isolation; plus the outbound rule that no Dental event waits for a Kiorex receiver that does not exist.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DENTAL_EVENTS } from "@kiorly/dental-domain";
import { buildSite, createWorld, who } from "./helpers.ts";
import type { World } from "./helpers.ts";
import type { Principal } from "../src/auth.ts";
import { contractPort, DENTAL_AGGREGATES } from "../src/wire.ts";

let w: World; let S: Awaited<ReturnType<typeof buildSite>>; let O: Awaited<ReturnType<typeof buildSite>>;
const svc = (org: string): Principal => ({ userId: "kiorex-platform", orgId: org, role: "SERVICE", permissions: ["dental.inbox.deliver"] });
const ops = (org: string): Principal => ({ userId: "ops-1", orgId: org, role: "STAFF", permissions: ["dental.inbox.replay", "dental.view"] });
const revoked = (patientId: string, purposeCode: string, extra: Record<string, unknown> = {}) => ({ eventId: randomUUID(), type: "PatientConsentRevoked", aggregateType: "PatientConsent", aggregateId: `con-${patientId}`, occurredAt: "2027-02-10T08:00:00.000Z", data: { patientId, consentId: "con-1", purposeCode, eventVersion: 1, tenantId: "t", correlationId: "c", ...extra } });
const code = async (p: Promise<unknown>) => { try { await p; return "OK"; } catch (e) { return (e as { code?: string }).code; } };
const links = async (org: string) => (await w.db.system((c) => c.query("select kiorex_user_ref, revoked_at from patient_links where org_id=$1 order by kiorex_user_ref", [org]))).rows as { kiorex_user_ref: string; revoked_at: Date | null }[];

before(async () => {
  w = await createWorld(); S = await buildSite(w, { label: "inb", kiorex: "CONNECTED" }); O = await buildSite(w, { label: "inbo", kiorex: "CONNECTED" });
  for (const [org, ref] of [[S.orgId, "kx-user-1"], [S.orgId, "kx-user-2"], [O.orgId, "kx-user-1"]]) await w.db.system((c) => c.query("insert into patient_links(org_id,kiorex_user_ref,patient_ref) values($1,$2,'pt1')", [org, ref]));
});
after(async () => { await w.close(); });

test("every Dental domain event is a published contract event with an aggregate mapping", () => {
  for (const name of Object.keys(DENTAL_EVENTS)) { assert.ok(contractPort.dataFields(name), `${name} in @kiorex/contracts`); assert.ok(DENTAL_AGGREGATES[name], `${name} aggregate`); }
});

test("gates: only the platform service identity with the permission delivers, and only with dental.marketplace on", async () => {
  assert.equal(await code(w.app.deliverInbound({ ...svc(S.orgId), role: "STAFF" }, { source: "kiorex", event: revoked("kx-user-1", "DATA_SHARING") })), "FORBIDDEN");
  assert.equal(await code(w.app.deliverInbound({ ...svc(S.orgId), permissions: [] }, { source: "kiorex", event: revoked("kx-user-1", "DATA_SHARING") })), "FORBIDDEN");
  await w.db.system((c) => c.query("insert into flag_state(org_id,key,enabled,updated_by) values($1,'dental.marketplace',false,'test') on conflict (org_id,key) do update set enabled=false", [S.orgId]));
  assert.equal(await code(w.app.deliverInbound(svc(S.orgId), { source: "kiorex", event: revoked("kx-user-1", "DATA_SHARING") })), "FEATURE_DISABLED");
  await w.db.system((c) => c.query("update flag_state set enabled=true where org_id=$1 and key='dental.marketplace'", [S.orgId]));
  assert.equal(await code(w.app.deliverInbound(svc(S.orgId), { source: "bad source!", event: revoked("kx-user-1", "X") })), "INVALID_INPUT");
});

test("consent revocation revokes the patient-app link of that Kiorex user only; a marketing revocation changes nothing; a duplicate is ignored; audited", async () => {
  assert.equal((await w.app.deliverInbound(svc(S.orgId), { source: "kiorex", event: revoked("kx-user-1", "MARKETING") })).outcome, "APPLIED");
  assert.ok((await links(S.orgId)).every((l) => l.revoked_at === null));
  const e = revoked("kx-user-1", "DATA_SHARING");
  assert.equal((await w.app.deliverInbound(svc(S.orgId), { source: "kiorex", event: e })).outcome, "APPLIED");
  assert.equal((await w.app.deliverInbound(svc(S.orgId), { source: "kiorex", event: e })).outcome, "DUPLICATE_IGNORED");
  assert.deepEqual((await links(S.orgId)).map((l) => [l.kiorex_user_ref, l.revoked_at !== null]), [["kx-user-1", true], ["kx-user-2", false]]);
  assert.equal((await links(O.orgId))[0]!.revoked_at, null, "another organisation's link is untouched");
  const n = (await w.db.system((c) => c.query("select count(*)::int n from audit_log where org_id=$1 and action='CONSENT_REVOKED_APPLIED'", [S.orgId]))).rows[0].n; assert.equal(n, 1);
});

test("a malformed event is dead at once; replay needs the permission and a reason, is audited; another tenant sees nothing", async () => {
  const bad = revoked("kx-user-2", "DATA_SHARING", { purposeCode: 42 });
  assert.equal((await w.app.deliverInbound(svc(S.orgId), { source: "kiorex", event: bad })).outcome, "DEAD_LETTERED");
  const dead = await w.app.listInbound(ops(S.orgId), "DEAD"); assert.equal(dead.length, 1); assert.match(dead[0].last_error, /purposeCode/);
  assert.equal((await w.app.listInbound(ops(O.orgId), "DEAD")).length, 0);
  assert.equal(await code(w.app.listInbound(who.dentist(S.orgId))), "FORBIDDEN");
  assert.equal(await code(w.app.replayInbound(ops(S.orgId), { eventIds: [bad.eventId] })), "REASON_REQUIRED");
  const r = await w.app.replayInbound(ops(S.orgId), { eventIds: [bad.eventId], reason: "still malformed, confirm" });
  assert.equal(r.results[0]!.outcome, "DEAD_LETTERED", "a replay cannot make a malformed event valid");
  const n = (await w.db.system((c) => c.query("select count(*)::int n from audit_log where org_id=$1 and action='INBOX_REPLAYED'", [S.orgId]))).rows[0].n; assert.equal(n, 1);
});

test("outbound: a connected practice keeps its Dental events local (no Kiorex receiver exists), so nothing piles up as PENDING", async () => {
  const pend = (await w.db.system((c) => c.query("select count(*)::int n from outbox where status='PENDING'"))).rows[0].n; assert.equal(pend, 0);
  assert.deepEqual(await w.app.listOutbound(ops(S.orgId), "PENDING"), []);
});
