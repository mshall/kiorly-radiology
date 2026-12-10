// S02 waitlist, S07 follow-up reminders, S08 feedback on a private database: offers only to patients who agreed to messages (others listed for a phone
// call), the first of two parallel acceptances books the freed slot, unanswered offers lapse; reminders for recommended follow-up imaging once per spacing;
// a review invitation after a completed visit, a low score opens one complaint with clocks; the hub requests use the contracts 1.60.0 Radiology templates.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { createHmac, randomUUID } from "node:crypto";
import { buildRequest } from "../src/comms.ts";

const CB = "synthetic-comms-callback-secret-02";
const signed = (body: string) => { const ts = String(Math.floor(Date.now() / 1000)); return { "x-kiorly-timestamp": ts, "x-kiorly-signature": `sha256=${createHmac("sha256", CB).update(`${ts}.${body}`).digest("hex")}` }; };

let w: World; let S: Site; let A = "", B = "", C = "";
const rec = () => who.reception(S.orgId);
const newPatient = async (n: string) => (await w.app.registerPatient(rec(), { fullName: `Synthetic ${n}`, sex: "F" as const, dob: "1985-03-03", phone: `0102${Math.floor(Math.random() * 1e7)}` })).patientKey as string;
async function book(start: string, patientKey = S.patientKey) {
  const b: any = await w.app.createBooking(rec(), { serviceId: S.usService, patientKey, equipmentId: S.us, start, end: new Date(Date.parse(start) + 1_800_000).toISOString() });
  const id = b.bookingId as string; const st = (await w.db.system((c) => c.query("select state from bookings where id=$1", [id]))).rows[0].state;
  if (st !== "CONFIRMED") await w.app.bookingEvent(rec(), id, "confirm", `c-${id}`);
  return id;
}
const logged = (template: string) => w.db.system(async (c) => (await c.query("select recipient, data from notifications_log where template=$1 order by id", [template])).rows);
before(async () => {
  w = await createWorld(() => ({ commsCallbackSecrets: [CB] })); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "eng" });
  await w.app.setConfig(who.kiorly(S.orgId), "walk_in_modalities", ["US"], "walk-in US");
  A = await newPatient("A"); B = await newPatient("B"); C = await newPatient("C");
  w.clock.t = Date.parse("2027-01-12T06:00:00.000Z");
});
after(async () => { await w?.close(); });

test("S02: a cancellation offers the slot to consenting waiting patients in priority order; two parallel acceptances book once; lapse returns to waiting", async () => {
  for (const k of [A, B]) await w.app.setMessagingConsent(rec(), k, { consent: true });
  await w.app.addToWaitlist(rec(), { patientKey: A, serviceId: S.usService, priority: "ROUTINE" });
  await w.app.addToWaitlist(rec(), { patientKey: B, serviceId: S.usService, priority: "URGENT" });
  await w.app.addToWaitlist(rec(), { patientKey: C, serviceId: S.usService, priority: "SOON" });
  await rejectsCode(w.app.addToWaitlist(rec(), { patientKey: A, serviceId: S.usService }), "DUPLICATE");
  const freed = await book("2027-01-12T14:00:00.000Z");
  await w.app.bookingEvent(rec(), freed, "cancel", `x-${freed}`);
  const offers = await w.db.system(async (c) => (await c.query("select id, patient_key from slot_offers where org_id=$1 order by offered_at, patient_key", [S.orgId])).rows);
  assert.deepEqual(new Set(offers.map((o) => o.patient_key)), new Set([A, B]), "C has no messaging consent: phone list only");
  const sent = await logged("radiology_waitlist_offer"); assert.equal(sent.length, 2); assert.deepEqual(Object.keys(sent[0].data).sort(), ["offerId", "startsAt"]);
  const offA = offers.find((o) => o.patient_key === A)!.id, offB = offers.find((o) => o.patient_key === B)!.id;
  await rejectsCode(w.app.answerSlotOffer(who.patient(S.orgId, A), offB, { answer: "ACCEPT" }), "NOT_FOUND");
  const both = await Promise.all([w.app.answerSlotOffer(who.patient(S.orgId, A), offA, { answer: "ACCEPT" }), w.app.answerSlotOffer(who.patient(S.orgId, B), offB, { answer: "ACCEPT" })]);
  assert.deepEqual(both.map((r) => r.result).sort(), ["ACCEPTED", "TAKEN"]);
  const won = both.find((r) => r.result === "ACCEPTED") as { bookingId: string };
  assert.equal((await w.db.system((c) => c.query("select state from bookings where id=$1", [won.bookingId]))).rows[0].state, "CONFIRMED");
  const states = Object.fromEntries((await w.app.listWaitlist(rec())).entries.map((e: any) => [e.patientKey, e.state]));
  assert.equal(Object.values(states).filter((s) => s === "BOOKED").length, 1); assert.equal(Object.values(states).filter((s) => s === "WAITING").length, 2);

  const r2 = await w.app.offerSlot(rec(), { serviceId: S.usService, equipmentId: S.us, start: "2027-01-12T15:00:00.000Z", end: "2027-01-12T15:30:00.000Z", minutes: 10 });
  assert.equal(r2.phoneOnly.length, 1); assert.equal(r2.offers.length, 1);
  w.clock.t = Date.parse("2027-01-12T06:11:00.000Z"); assert.equal((await w.app.waitlistTick()).lapsed, 1);
  assert.equal((await w.app.answerSlotOffer(rec(), r2.offers[0]!.offerId, { answer: "ACCEPT" })).result, "LAPSED");
});

test("S07: a recommended follow-up is reminded once per spacing with consent; without consent it is a phone item; outcome counted", async () => {
  const ins = (id: string, pk: string, due: string) => w.db.system((c) => c.query("insert into report_followups(org_id,id,report_id,exam_id,patient_key,scheme,category,action,due_on,rule_approved_by) values($1,$2,$3,$4,$5,'BIRADS','3','SHORT_INTERVAL',$6,'rad-1')", [S.orgId, id, `r-${id}`, `e-${id}`, pk, due]));
  await ins("fu-1", A, "2027-01-20"); await ins("fu-2", C, "2027-01-20");
  const due = await w.app.recallDueList(rec()); assert.equal(due.items.find((i: any) => i.followupId === "fu-2")!.contact, "PHONE"); assert.equal(due.items.find((i: any) => i.followupId === "fu-1")!.status, "UPCOMING");
  assert.equal((await w.app.recallTick()).queued, 1); assert.equal((await w.app.recallTick()).queued, 0, "spacing: not again today");
  assert.deepEqual((await logged("radiology_recall_reminder")).map((r) => r.data), [{ followupId: "fu-1" }]);
  await w.app.closeFollowup(rec(), "fu-1", { outcome: "BOOKED" });
  assert.equal((await w.app.recallStats(rec())).stats["radiology-recommended"]!.booked, 1);
});

test("S08: invitation after a completed visit, low score opens one complaint the manager works through; hub requests use the Radiology templates", async () => {
  await w.app.setMessagingConsent(rec(), S.patientKey, { consent: true });
  const v = await book("2027-01-13T08:00:00.000Z");
  await w.db.system((c) => c.query("update bookings set state='COMPLETED' where id=$1", [v])); // fixture: the visit is done (acquisition flow tested elsewhere)
  await rejectsCode(w.app.myFeedback(who.patient(S.orgId, A), v, { answers: { nps: 9 } }), "NOT_FOUND");
  w.clock.t = Date.parse("2027-01-13T09:00:00.000Z"); assert.equal((await w.app.feedbackTick()).queued, 0, "within two hours");
  w.clock.t = Date.parse("2027-01-13T11:00:00.000Z"); assert.equal((await w.app.feedbackTick()).queued, 1); assert.equal((await w.app.feedbackTick()).queued, 0);
  await rejectsCode(w.app.myFeedback(who.patient(S.orgId, S.patientKey), v, { answers: { nps: 11 } }), "FEEDBACK_INVALID");
  const r = await w.app.myFeedback(who.patient(S.orgId, S.patientKey), v, { answers: { nps: 3, comment: "long wait" } }); assert.equal(r.low, true); assert.ok(r.complaintId);
  await rejectsCode(w.app.myFeedback(who.patient(S.orgId, S.patientKey), v, { answers: { nps: 9 } }), "DUPLICATE");
  const id = r.complaintId!;
  await w.app.moveComplaint(who.admin(S.orgId), id, { to: "ACKNOWLEDGED" });
  await assert.rejects(w.app.moveComplaint(who.admin(S.orgId), id, { to: "RESOLVED" }));
  assert.equal((await w.app.moveComplaint(who.admin(S.orgId), id, { to: "RESOLVED", note: "called the patient, apologised, changed the rota" })).state, "RESOLVED");
  const sum = await w.app.feedbackSummary(who.admin(S.orgId)); assert.equal(sum.nps.detractors, 1); assert.equal(sum.complaints.length, 1);

  await w.db.system((c) => c.query("update patients set kiorex_passport_ref='kx-synthetic-1' where patient_key=$1", [S.patientKey]));
  for (const [template, data, key, basis] of [["radiology_waitlist_offer", { offerId: "o1", startsAt: "2027-01-14T08:00:00.000Z" }, "radiology.waitlist_offer", "CONSENT"], ["radiology_recall_reminder", { followupId: "fu-1" }, "radiology.recall_reminder", "CONSENT"], ["radiology_review_invitation", { bookingId: v }, "radiology.review_invitation", "CONSENT"]] as const) {
    const out = await w.db.tenant(S.orgId, (c) => buildRequest(c, S.orgId, { idempotencyKey: `k-${template}`, recipientUserId: `pt-${S.patientKey}`, template, channel: "PUSH", data: data as never, orgId: S.orgId }, true));
    assert.ok(out.req, `${template}: ${out.reason}`); assert.equal(out.req!.templateKey, key); assert.equal(out.req!.consent.basis, basis); assert.equal(out.req!.dryRun, true); assert.deepEqual(out.req!.channels, ["PUSH"]); if (template === "radiology_review_invitation") assert.equal(out.req!.deepLink?.kind, "APPOINTMENT", "no booking id as a SURVEY ref (it would become a URL)");
  }
});

test("a hub opt-out stops offers, reminders and invitations for that patient; lifting it restores them", async () => {
  const optOut = async (lifted: boolean) => { const body = JSON.stringify({ eventId: randomUUID(), type: "CommunicationOptOutRecorded", occurredAt: new Date().toISOString(), data: { orgId: S.orgId, recipientRef: A, channel: "ALL", scope: "ALL_NON_ESSENTIAL", source: "STOP_KEYWORD", lifted, recordedAt: new Date().toISOString(), eventVersion: 1 } }); return w.app.receiveCommsStatus(body, signed(body)); };
  const contactOfA = async () => (await w.app.recallDueList(rec())).items.find((i: any) => i.patientKey === A && i.followupId === "fu-3")?.contact;
  await w.db.system((c) => c.query("insert into report_followups(org_id,id,report_id,exam_id,patient_key,scheme,category,action,due_on,rule_approved_by) values($1,'fu-3','r-fu-3','e-fu-3',$2,'LUNG_RADS','3','SHORT_INTERVAL','2027-01-25','rad-1')", [S.orgId, A]));
  assert.equal(await contactOfA(), "MESSAGE");
  await optOut(false); assert.equal(await contactOfA(), "PHONE", "opted out: phone only");
  await optOut(true); assert.equal(await contactOfA(), "MESSAGE", "lifted");
});
