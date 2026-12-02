// ADR-101 brief E.2: Dental reminders through the Kiorex MessagingHub. OFF = unchanged; shadow = existing notifier plus a dryRun request; primary = queued in the
// reminder's own transaction, nothing rendered is sent, dental.messaging still gates messaging at all, unreachable patients are skipped with a reason; callbacks signed.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { checkTemplateVariables } from "@kiorex/contracts";
import { buildSite, createWorld, iso, ok, who, T0 } from "./helpers.ts";
import type { World } from "./helpers.ts";

const CB = "synthetic-dental-callback-secret-01";
let w: World; let S: Awaited<ReturnType<typeof buildSite>>;
const front = (org: string) => ({ ...who.dentist(org), permissions: [...who.dentist(org).permissions, "dental.front_desk"] });
const comms = async () => (await w.db.system((c) => c.query("select purpose, state, idempotency_key, request from comms_outbox where org_id=$1 order by created_at", [S.orgId]))).rows;
const reminders = async () => (await w.db.system((c) => c.query("select id, state, reason, provider_ref from reminders where org_id=$1 order by id", [S.orgId]))).rows;
const setFlag = (key: string, on: boolean) => w.db.system((c) => c.query("insert into flag_state(org_id,key,enabled,updated_by,gate_evidence) values($1,$2,$3,'test','G-test') on conflict (org_id,key) do update set enabled=$3", [S.orgId, key, on]));
let n = 0;
async function dueReminder(linked: boolean) {
  const ref = `hub${++n}`; const fd = front(S.orgId);
  ok(await w.call(fd, "POST", "/v1/patients", { patientRef: ref, dob: "1990-01-01", profile: { fullName: "Synthetic Person", locale: "en", messagingOptIn: true, allergies: [], conditions: [], medications: [] } }));
  if (linked) await w.db.system((c) => c.query("insert into patient_links(org_id,kiorex_user_ref,patient_ref) values($1,$2,$3)", [S.orgId, `kxu-${ref}`, ref]));
  ok(await w.call(fd, "POST", "/v1/appointments", { chairId: "chair1", dentistId: `dr-${n}`, reason: "check-up", appointmentId: `a${n}`, patientRef: ref, start: iso(String(8 + n).padStart(2, "0")), end: iso(String(8 + n).padStart(2, "0"), "30") }));
  w.clock.t = Date.parse(iso(String(8 + n).padStart(2, "0"))) - 23 * 3_600_000; // the 24-hour reminder of this appointment is due
  const r = ok(await w.call(who.admin(S.orgId), "POST", "/v1/reminders/run", {})); w.clock.t = Date.parse(T0); return r;
}
const signed = (body: string) => { const ts = String(Math.floor(Date.now() / 1000)); return { "x-kiorly-timestamp": ts, "x-kiorly-signature": `sha256=${createHmac("sha256", CB).update(`${ts}.${body}`).digest("hex")}` }; };

before(async () => { w = await createWorld({ commsCallbackSecrets: [CB] } as never); S = await buildSite(w, { label: "dcomms" }); });
after(async () => { await w.close(); });

test("the manifest declares dental.comms_via_hub (launch-locked, off by default)", async () => {
  const { dentalManifest } = await import("@kiorly/dental-domain");
  const f = dentalManifest.featureFlags.find((x) => x.key === "dental.comms_via_hub"); assert.ok(f); assert.equal(f!.defaultOn, false); assert.equal(f!.launchLocked, true);
});

test("flag OFF: reminders behave exactly as before and nothing is queued for the hub", async () => {
  const r = await dueReminder(true); assert.equal(r.sent, 1); assert.equal((await comms()).length, 0);
});

test("shadow: the existing notifier sends and the hub gets a dryRun APPOINTMENT_REMINDER without rendered text or names", async () => {
  await setFlag("dental.comms_via_hub", true);
  const r = await dueReminder(true); assert.equal(r.sent, 1);
  const q = (await comms()).at(-1)!; assert.equal(q.purpose, "APPOINTMENT_REMINDER"); assert.equal(q.request.dryRun, true); assert.equal(q.request.recipient.kind, "PATIENT");
  assert.ok(!/Synthetic Person|text|body/.test(JSON.stringify(q.request)), "no rendered text and no names");
  assert.equal(q.request.templateKey, "dental.appointment_reminder", "contracts 1.33.0 catalogue key");
  assert.deepEqual(Object.keys(q.request.variables).sort(), ["date", "org", "time"], "catalogue variables only (org, date, time); no ids");
  assert.equal(q.request.deepLink.kind, "APPOINTMENT"); assert.match(q.request.deepLink.ref, /^a\d+$/, "the appointment id travels in deepLink.ref");
  assert.equal(checkTemplateVariables(q.request.templateKey, q.request.purpose, q.request.variables), null);
});

test("primary: queued in the reminder's transaction; dental.messaging off skips with a reason; an unlinked patient is skipped as unreachable", async () => {
  ok(await w.call(who.admin(S.orgId), "PUT", "/v1/config/dental/ORGANIZATION", { value: { commsHubMode: "primary" }, reason: "cut-over test org" }));
  assert.equal((await w.call(who.admin(S.orgId), "PUT", "/v1/config/dental/ORGANIZATION", { value: { commsHubMode: "loud" }, reason: "bad" })).body.code, "CONFIG_INVALID");
  await setFlag("dental.messaging", false);
  await dueReminder(true); assert.equal((await reminders()).find((x: any) => x.reason === "MESSAGING_FLAG_OFF")?.state, "SKIPPED");
  await setFlag("dental.messaging", true);
  const before = (await comms()).length; await dueReminder(true);
  const q = (await comms()).slice(before); assert.equal(q.length, 1); assert.equal(q[0].state, "PENDING"); assert.equal(q[0].request.dryRun, undefined);
  assert.ok((await reminders()).some((x: any) => x.state === "SENT" && String(x.provider_ref).startsWith("hub:")));
  await dueReminder(false); assert.ok((await reminders()).some((x: any) => x.state === "SKIPPED" && x.reason === "HUB_UNREACHABLE"));
});

test("status callback over HTTP: signed, de-duplicated, a hub failure marks the reminder FAILED; a bad signature is 401", async () => {
  const q = (await comms()).find((x: any) => !x.request.dryRun)!;
  const body = JSON.stringify({ eventId: randomUUID(), type: "CommunicationFailed", occurredAt: new Date().toISOString(), data: { orgId: S.orgId, idempotencyKey: q.idempotency_key, communicationId: "cm_1", failureCode: "UNREACHABLE" } });
  const post = (h: Record<string, string>) => fetch(`${w.base}/api/v1/webhooks/kiorex/communications`, { method: "POST", headers: { "content-type": "application/json", ...h }, body });
  assert.equal((await post({ "x-kiorly-timestamp": String(Math.floor(Date.now() / 1000)), "x-kiorly-signature": "sha256=00" })).status, 401);
  assert.equal((await (await post(signed(body))).json()).status, "APPLIED");
  assert.equal((await (await post(signed(body))).json()).status, "DUPLICATE");
  const id = q.idempotency_key.split(":").slice(2).join(":");
  assert.equal((await reminders()).find((x: any) => x.id === id)?.state, "FAILED");
});

test("7-day purge: a final reminder request older than 7 days keeps only recipient ref, kind and subjectRef, without variables; a second run is a no-op", async () => {
  await w.db.system((c) => c.query("update comms_outbox set state='SENT', final_at = now() - interval '8 days' where org_id=$1 and request->>'dryRun' is null", [S.orgId]));
  const n = await w.app.commsStore.purgeFinal(Date.now()); assert.ok(n >= 1);
  for (const r of (await comms()).filter((x: any) => !x.request.dryRun)) { assert.deepEqual(Object.keys(r.request.recipient).sort(), ["kind", "ref", "subjectRef"]); assert.equal(r.request.variables, undefined); }
  assert.equal(await w.app.commsStore.purgeFinal(Date.now()), 0);
});

test("primary, recall: dental.recall_reminder with the org only, opted-in consent, the recall id in deepLink.ref", async () => {
  await w.db.system((c) => c.query("insert into reminders(org_id,id,patient_ref,recall_id,kind,channel,locale,scheduled_for,state) values($1,'rem-recall-1','hub1','rc-1','RECALL_DUE','SMS','en',$2,'PENDING')", [S.orgId, new Date(Date.parse(T0) - 60_000)]));
  ok(await w.call(who.admin(S.orgId), "POST", "/v1/reminders/run", {}));
  const q = (await comms()).find((x: any) => x.idempotency_key.endsWith(":rem-recall-1"))!;
  assert.equal(q.purpose, "RECALL_REMINDER"); assert.equal(q.request.templateKey, "dental.recall_reminder"); assert.equal(q.request.consent.basis, "OPTED_IN");
  assert.deepEqual(Object.keys(q.request.variables), ["org"]); assert.deepEqual(q.request.deepLink, { kind: "NONE", ref: "rc-1" });
  assert.equal(checkTemplateVariables(q.request.templateKey, q.request.purpose, q.request.variables), null);
});
