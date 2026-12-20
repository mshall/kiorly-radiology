import { CONTROL_PLANE_PRODUCT_KEY_HEADER } from "@kiorly/contracts";
// ADR-101 brief E.1: Radiology notifications through the Kiorly MessagingHub. Flag OFF = unchanged; shadow = legacy plus a dryRun request; primary = queued for the
// hub and the legacy sender skipped; critical findings local first and never "delivered" by a queue; hub down = nothing waits; signed status callbacks.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { commsClient } from "@kiorly/engines";
import { checkTemplateVariables } from "@kiorly/contracts";
import { buildSite, createWorld, draftFlow, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

const CB = "synthetic-comms-callback-secret-01";
let w: World; let S: Site; let hour = 0;
const flags = (on: boolean) => w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: ["radiology.enabled", "radiology.marketplace", ...(on ? ["radiology.comms_via_hub"] : [])], gateEvidence: { "radiology.enabled": "G", "radiology.marketplace": "G", ...(on ? { "radiology.comms_via_hub": "G-test" } : {}) } }, "comms test");
const rows = async () => (await w.db.system((c) => c.query("select id, purpose, state, attempts, idempotency_key, request, final_status from comms_outbox where org_id=$1 order by created_at", [S.orgId]))).rows;
const chain = [{ level: 0, recipientUserId: "dr-ref", ackWithinMinutes: 10 }, { level: 1, recipientUserId: "director-1", ackWithinMinutes: 10 }];
async function critical(channels: ("PUSH" | "SMS" | "PHONE_CALL" | "EMAIL")[] = ["PUSH", "PHONE_CALL"]) {
  const f = await draftFlow(w, S, String(8 + hour++).padStart(2, "0"));
  await w.app.saveReportDraft(f.rad, f.reportId, { language: "en", technique: "t", findings: "f (synthetic)", impression: "i (synthetic)" });
  return w.app.raiseCritical(f.rad, f.reportId, { description: "SECRET-FINDING synthetic", responsibleClinicianId: "dr-ref", channels, chain });
}
const signed = (body: string) => { const ts = String(Math.floor(Date.now() / 1000)); return { "x-kiorly-timestamp": ts, "x-kiorly-signature": `sha256=${createHmac("sha256", CB).update(`${ts}.${body}`).digest("hex")}` }; };

before(async () => {
  w = await createWorld(() => ({ commsCallbackSecrets: [CB] })); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "comms" });
  await w.db.system((c) => c.query("insert into push_devices(id,org_id,user_id,platform,token) values('dev-1',$1,'dr-ref','fcm','tok-synthetic-1')", [S.orgId]));
});
after(async () => { await w.close(); });

test("flag OFF: the legacy notifier is used exactly as before and nothing is queued for the hub", async () => {
  const before = w.notify.sent.length; await critical(["SMS"]);
  assert.ok(w.notify.sent.length > before); assert.equal((await rows()).length, 0);
});

test("shadow (flag ON, default mode): legacy still sends and the hub gets a dryRun request with ids only", async () => {
  await flags(true); const before = w.notify.sent.length; await critical();
  assert.ok(w.notify.sent.length > before, "legacy still sends");
  const r = (await rows()).at(-1)!; assert.equal(r.purpose, "SAFETY_ALERT"); assert.equal(r.request.dryRun, true); assert.match(r.idempotency_key, /:shadow$/);
  assert.equal(r.request.recipient.kind, "STAFF"); assert.equal(r.request.recipient.push[0].deviceRef, "dev-1"); assert.equal(r.request.consent.basis, "SAFETY");
  assert.ok(!JSON.stringify(r.request).includes("SECRET-FINDING"), "no finding text ever goes to the hub");
  assert.equal(r.request.templateKey, "radiology.safety_alert", "contracts 1.33.0 catalogue key (one template per purpose)");
  assert.deepEqual(Object.keys(r.request.variables), ["org"], "catalogue variables only; ids are not variables");
  assert.equal(r.request.deepLink.kind, "ALERT"); assert.match(r.request.deepLink.ref, /^[0-9a-f-]{36}$/, "the finding id travels in deepLink.ref");
  assert.equal(checkTemplateVariables(r.request.templateKey, r.request.purpose, r.request.variables), null, "the hub's own template check passes");
  assert.equal(r.request.locale, undefined, "no locale: the hub uses the recipient's preference, else the market default");
});

test("primary: the legacy sender is skipped, the request is queued, the finding is committed first, and a queued safety alert is never 'delivered'", async () => {
  await w.app.setConfig(who.admin(S.orgId), "comms_hub", { mode: "primary" }, "cut-over test org");
  await rejectsCode(w.app.setConfig(who.admin(S.orgId), "comms_hub", { mode: "loud" }, "bad"), "INVALID_CONFIG");
  const before = w.notify.sent.length; const cf = await critical();
  assert.deepEqual(w.notify.sent.slice(before).map((x) => x.channel), ["PHONE_CALL"], "in primary mode only the human phone path stays on the legacy notifier");
  assert.deepEqual(cf.deliveryFailures, ["PUSH"], "queued is not delivered for a safety alert");
  const r = (await rows()).at(-1)!; assert.equal(r.state, "PENDING"); assert.equal(r.request.dryRun, undefined);
  const fr = (await w.db.system((c) => c.query("select data from critical_findings where id=$1", [cf.findingId]))).rows[0].data; assert.deepEqual(fr.deliveryFailures, ["PUSH"]);
});

test("hub down during a critical finding: the alert is local, escalation advances and flags the phone fallback, rows wait; nothing blocks", async () => {
  const cf = await critical();
  const down = new commsClient.CommsClient({ baseUrl: "http://hub.invalid", productKey: "kp_radiology_test", secret: "synthetic-product-secret-0123456789", http: async () => { throw new Error("ECONNREFUSED"); }, inlineRetries: 0, sleep: async () => undefined });
  const disp = new commsClient.CommsDispatcher(w.app.commsStore as unknown as commsClient.CommsOutboxStore, down, { now: () => w.clock.t });
  const t1 = await disp.tick(); assert.ok(t1.retried >= 1 && t1.sent === 0);
  assert.ok((await rows()).every((r: any) => r.state === "PENDING"));
  assert.ok(JSON.stringify(await w.app.listCritical(who.radiologist(S.orgId))).includes(cf.findingId), "the finding is on the staff list without the hub");
  w.notify.failChannels.add("PHONE_CALL"); // the next level cannot be reached by the legacy phone path either
  w.clock.t += 11 * 60_000; await w.app.escalationTick(); w.notify.failChannels.delete("PHONE_CALL");
  const d = (await w.db.system((c) => c.query("select data from critical_findings where id=$1", [cf.findingId]))).rows[0].data;
  assert.equal(d.deliveryStalledAtLevel, 1, "the unreachable level is recorded");
  const list = await w.app.listCritical(who.radiologist(S.orgId)); assert.equal(list.find((x: any) => x.id === cf.findingId).manual_fallback, true, "the staff list says phone now, without waiting for the end of the chain");
});

test("hub up: the dispatcher signs with the product key and the row becomes SENT; the body carries no clinical text", async () => {
  const seen: commsClient.CommsHttpRequest[] = [];
  const up = new commsClient.CommsClient({ baseUrl: "http://hub.local", productKey: "kp_radiology_test", secret: "synthetic-product-secret-0123456789", http: async (r) => { seen.push(r); const b = JSON.parse(r.body ?? "{}"); return { status: 202, headers: {}, body: JSON.stringify({ communicationId: `cm_${randomUUID().slice(0, 8)}`, status: "ACCEPTED", idempotencyKey: b.idempotencyKey }) }; } });
  await critical(); // a fresh safety alert (a safety request expires after 15 minutes at the hub contract)
  const disp = new commsClient.CommsDispatcher(w.app.commsStore as unknown as commsClient.CommsOutboxStore, up, { now: () => w.clock.t + 1000 });
  const t = await disp.tick(); assert.ok(t.sent >= 1);
  // the engine still emits the legacy header name; accept either
  assert.ok(seen.every((r) => r.headers[CONTROL_PLANE_PRODUCT_KEY_HEADER] === "kp_radiology_test"));
  assert.ok(seen.every((r) => !(r.body ?? "").includes("SECRET-FINDING")));
  assert.ok((await rows()).some((r: any) => r.state === "SENT"));
});

test("status callback: signature checked, dead devices revoked, final status recorded, a replay is a duplicate; unsigned or unconfigured is refused", async () => {
  const r = (await rows()).find((x: any) => x.state === "SENT")!;
  const ev = { eventId: randomUUID(), type: "CommunicationFailed", occurredAt: new Date().toISOString(), data: { orgId: S.orgId, idempotencyKey: r.idempotency_key, communicationId: "cm_x", failureCode: "UNREACHABLE", deadDeviceRefs: ["dev-1"] } };
  const body = JSON.stringify(ev);
  await rejectsCode(w.app.receiveCommsStatus(body, { "x-kiorly-timestamp": String(Math.floor(Date.now() / 1000)), "x-kiorly-signature": "sha256=00" }), "INVALID_SIGNATURE");
  assert.equal((await w.app.receiveCommsStatus(body, signed(body))).status, "APPLIED");
  assert.equal((await w.app.receiveCommsStatus(body, signed(body))).status, "DUPLICATE");
  assert.equal((await rows()).find((x: any) => x.id === r.id)!.final_status, "CommunicationFailed");
  assert.ok((await w.db.system((c) => c.query("select revoked_at from push_devices where id='dev-1'"))).rows[0].revoked_at, "the dead device is revoked");
  const w2 = await createWorld(); try { await rejectsCode(w2.app.receiveCommsStatus(body, signed(body)), "COMMS_NOT_CONFIGURED"); } finally { await w2.close(); }
});

test("7-day purge: final rows older than 7 days keep only recipient ref, kind and subjectRef (push tokens and variables gone); recent and pending rows untouched; a second run is a no-op", async () => {
  const all = await rows(); const final = all.filter((r: any) => r.state !== "PENDING"); assert.ok(final.length >= 1 && final.some((r: any) => r.request.recipient.push), "a final row still holds push tokens before the purge");
  const old = final[0].id, recent = final[1]?.id;
  await w.db.system((c) => c.query("update comms_outbox set final_at = now() - interval '8 days' where id=$1", [old]));
  if (recent) await w.db.system((c) => c.query("update comms_outbox set final_at = now() - interval '6 days' where id=$1", [recent]));
  const n = await w.app.commsStore.purgeFinal(Date.now()); assert.ok(n >= 1);
  const after = await rows(); const o = after.find((r: any) => r.id === old)!;
  assert.deepEqual(Object.keys(o.request.recipient).sort(), ["kind", "ref"]); assert.equal(o.request.variables, undefined);
  assert.ok(!JSON.stringify(o.request).includes("tok-synthetic"), "no push token survives");
  if (recent) assert.ok(after.find((r: any) => r.id === recent)!.request.recipient.push, "a row final for less than 7 days keeps its data");
  for (const r of after.filter((x: any) => x.state === "PENDING")) assert.deepEqual(r.request, all.find((x: any) => x.id === r.id)!.request, "pending rows are never purged");
  assert.equal(await w.app.commsStore.purgeFinal(Date.now()), 0, "idempotent: nothing left to purge");
});

test("appointment reminder through the hub: catalogue key, language-neutral date and time in the centre's time zone, no locale, booking id in deepLink.ref", async () => {
  const { buildRequest } = await import("../src/comms.ts");
  await w.db.system((c) => c.query("update patients set kiorly_passport_ref='kxp_rem_1' where org_id=$1 and patient_key=$2", [S.orgId, S.patientKey]));
  await w.db.system((c) => c.query("insert into bookings(id,org_id,branch_id,department_id,service_id,modality,patient_key,state,state_version,starts_at,ends_at) values('bk-rem',$1,$2,$3,$4,'CT',$5,'CONFIRMED',0,'2027-03-04T08:30:00Z','2027-03-04T09:00:00Z')", [S.orgId, S.branchId, S.deptId, S.ctService, S.patientKey]));
  const out = await w.db.tenant(S.orgId, (c) => buildRequest(c as never, S.orgId, { idempotencyKey: "reminder:bk-rem", recipientUserId: `pt-${S.patientKey}`, template: "radiology_appointment_reminder", channel: "PUSH", data: { bookingId: "bk-rem" }, orgId: S.orgId }, false));
  const r = out.req!; assert.ok(r, String(out.reason));
  assert.equal(r.templateKey, "radiology.appointment_reminder"); assert.equal(r.locale, undefined);
  assert.deepEqual(r.variables, { org: r.variables!.org, date: "2027-03-04", time: "10:30" }, "Africa/Cairo is UTC+2; Latin digits, no month name");
  assert.deepEqual(r.deepLink, { kind: "APPOINTMENT", ref: "bk-rem" }); assert.deepEqual(r.recipient, { ref: S.patientKey, kind: "PATIENT", subjectRef: "kxp_rem_1" });
  assert.equal(checkTemplateVariables(r.templateKey, r.purpose, r.variables), null);
});
