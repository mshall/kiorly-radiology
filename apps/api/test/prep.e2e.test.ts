// R11 exam preparation: the centre's AR/EN text per service (else per modality), shown on the booking to staff and to the patient who owns it; an early prep
// notice only when the centre asks for one more than a day ahead, once per booking; switched off = no instructions shown.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site; let other = "";
before(async () => { w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "prep" }); await w.app.setConfig(who.kiorly(S.orgId), "walk_in_modalities", ["US", "CT"], "prep test"); other = (await w.app.registerPatient(who.reception(S.orgId), { fullName: "Other Synthetic", sex: "F" as const, dob: "1980-02-02", phone: "01009990001" })).patientKey; });
after(async () => { await w?.close(); });

async function book(start: string, svc = S.usService, eq = S.us) {
  const b: any = await w.app.createBooking(who.reception(S.orgId), { serviceId: svc, patientKey: S.patientKey, equipmentId: eq, start, end: new Date(Date.parse(start) + 1_800_000).toISOString() });
  const id = b.bookingId as string; const st = (await w.db.system((c) => c.query("select state from bookings where id=$1", [id]))).rows[0].state; if (st !== "CONFIRMED") await w.app.bookingEvent(who.reception(S.orgId), id, "confirm", `c-${id}`);
  return id;
}

test("config is checked: both languages, one target per entry, bounded hours", async () => {
  const set = (v: unknown) => w.app.setConfig(who.admin(S.orgId), "prep_instructions" as never, v, "prep");
  await rejectsCode(set({ items: [{ modality: "US", en: "Fast 6 hours" }] }), "INVALID_CONFIG");
  await rejectsCode(set({ items: [{ modality: "US", serviceId: S.usService, en: "a", ar: "ب" }] }), "INVALID_CONFIG");
  await rejectsCode(set({ items: [{ modality: "US", en: "a", ar: "ب", sendHoursBefore: 200 }] }), "INVALID_CONFIG");
  await rejectsCode(set({ items: [{ modality: "US", en: "a", ar: "ب" }, { modality: "US", en: "b", ar: "ت" }] }), "INVALID_CONFIG");
});

test("instructions by service before modality; staff and the owning patient see them; another patient does not; an early notice once", async () => {
  await w.app.setConfig(who.admin(S.orgId), "prep_instructions" as never, { items: [
    { modality: "US", en: "Wear loose clothing.", ar: "ارتدِ ملابس فضفاضة." },
    { serviceId: S.ctService, en: "Fast for 4 hours before contrast.", ar: "صُم 4 ساعات قبل الصبغة.", fastingHours: 4, sendHoursBefore: 48 },
  ] }, "centre prep text");
  const us = await book("2027-01-14T07:00:00.000Z");
  const st = await w.app.bookingPrep(who.reception(S.orgId), us); assert.equal(st.prep?.source, "MODALITY"); assert.equal(st.prep?.ar, "ارتدِ ملابس فضفاضة.");
  const mine = await w.app.patientBookingPrep(who.patient(S.orgId, S.patientKey), us); assert.equal(mine.prep?.en, "Wear loose clothing.");
  await rejectsCode(w.app.patientBookingPrep(who.patient(S.orgId, other), us), "NOT_FOUND");
  await rejectsCode(w.app.patientBookingPrep(who.reception(S.orgId), us), "FORBIDDEN");

  const ct = await book("2027-01-13T09:00:00.000Z", S.ctService, S.ct);
  assert.equal((await w.app.bookingPrep(who.reception(S.orgId), ct)).prep?.fastingHours, 4);
  w.clock.t = Date.parse("2027-01-11T08:00:00.000Z"); assert.equal((await w.app.prepTick()).queued, 0, "49 hours before: not yet");
  w.clock.t = Date.parse("2027-01-11T10:00:00.000Z"); assert.equal((await w.app.prepTick()).queued, 1, "47 hours before: the early prep notice");
  assert.equal((await w.app.prepTick()).queued, 0, "once per booking");
  const logged = await w.db.system((c) => c.query("select template, data from notifications_log where idempotency_key=$1", [`prep:${ct}`]));
  assert.equal(logged.rows[0].template, "radiology_prep_instructions"); assert.deepEqual(Object.keys(logged.rows[0].data), ["bookingId"], "ids only, no prep text in the message");

  await w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: ["radiology.enabled", "radiology.marketplace"], gateEvidence: { "radiology.enabled": "TEST-GATE-1", "radiology.marketplace": "TEST-GATE-2" }, disabled: ["radiology.prep_instructions"] }, "switch off");
  assert.equal((await w.app.bookingPrep(who.reception(S.orgId), us)).prep, null, "off: nothing shown");
  await w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: ["radiology.enabled", "radiology.marketplace"], gateEvidence: { "radiology.enabled": "TEST-GATE-1", "radiology.marketplace": "TEST-GATE-2" }, disabled: [] }, "back on");
});
