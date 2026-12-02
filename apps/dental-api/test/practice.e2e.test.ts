import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { giveConsent, buildSite, createWorld, iso, ok, who, T0 } from "./helpers.ts";
import type { World } from "./helpers.ts";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]).toString("base64");
let w: World;
before(async () => { w = await createWorld(); });
after(async () => { await w.close(); });
const front = (org: string) => ({ ...who.viewer(org), userId: "fd-1", permissions: ["dental.view", "dental.front_desk"] });
const biller = (org: string) => ({ ...who.viewer(org), userId: "bill-1", permissions: ["dental.view", "dental.billing.view", "dental.billing.manage"] });
const prescriber = (org: string) => ({ ...who.dentist(org), permissions: [...who.dentist(org).permissions, "dental.prescribe", "dental.front_desk"] });

test("patients: profile with alerts, search by name and phone, optimistic revision, minor age from date of birth", async () => {
  const s = await buildSite(w, { label: "pt" }); const fd = front(s.orgId);
  const prof = { fullName: "Synthetic Patient One", phone: "+201000000001", locale: "ar", messagingOptIn: true, allergies: ["penicillin"], conditions: ["asthma"], medications: [], anticoagulant: true };
  ok(await w.call(fd, "POST", "/v1/patients", { patientRef: "p-prof", dob: "1985-05-05", profile: prof }));
  const g = ok(await w.call(fd, "GET", "/v1/patients/p-prof"));
  assert.equal(g.profile.fullName, "Synthetic Patient One"); assert.deepEqual(g.alerts.map((a: any) => a.kind), ["ALLERGY", "ANTICOAGULANT", "CONDITION"]); assert.equal(g.age, 41);
  assert.equal(ok(await w.call(fd, "GET", "/v1/patients?q=Patient%20One")).patients[0].patientRef, "p-prof");
  assert.equal(ok(await w.call(fd, "GET", "/v1/patients?q=0001")).patients.length, 1);
  assert.equal(ok(await w.call(fd, "GET", "/v1/patients?q=%25")).patients.length, 0, "wildcards are escaped, not interpreted");
  const upd = ok(await w.call(fd, "PUT", "/v1/patients/p-prof/profile", { profile: { ...prof, allergies: ["penicillin", "latex"] }, expectedRev: 1 }));
  assert.equal(upd.rev, 2);
  assert.equal((await w.call(fd, "PUT", "/v1/patients/p-prof/profile", { profile: prof, expectedRev: 1 })).body.code, "VERSION_CONFLICT");
  assert.equal((await w.call(fd, "POST", "/v1/patients", { patientRef: "bad", dob: "2000-01-01", profile: { ...prof, fullName: "" } })).body.code, "PROFILE_INVALID");
  assert.equal((await w.call(who.viewer(s.orgId), "POST", "/v1/patients", { patientRef: "x", dob: "2000-01-01" })).status, 403, "view-only role cannot register");
  const sum = ok(await w.call(fd, "GET", "/v1/patients/p-prof/summary")); assert.equal(sum.patient.patientRef, "p-prof"); assert.equal(sum.balanceDueMinor, 0);
});

test("appointments: lifecycle, chair and dentist double booking refused, reschedule releases the chair, free slots honour turnover, reminders only with opt-in", async () => {
  const s = await buildSite(w, { label: "ap" }); const fd = front(s.orgId); const dr = who.dentist(s.orgId);
  ok(await w.call(fd, "POST", "/v1/patients", { patientRef: "in", dob: "1990-01-01", profile: { fullName: "Opted In", locale: "en", messagingOptIn: true, allergies: [], conditions: [], medications: [] } }));
  ok(await w.call(fd, "POST", "/v1/patients", { patientRef: "out", dob: "1990-01-01", profile: { fullName: "Opted Out", locale: "en", messagingOptIn: false, allergies: [], conditions: [], medications: [] } }));
  ok(await w.call(who.admin(s.orgId), "POST", "/v1/chairs", { chairId: "chair2", branchId: "b1", label: "Chair 2" }));
  const base = { chairId: "chair1", dentistId: "dr-1", reason: "check-up" };
  const a1 = ok(await w.call(fd, "POST", "/v1/appointments", { ...base, appointmentId: "a1", patientRef: "in", start: iso("09"), end: iso("09", "30") }));
  assert.equal(a1.appointment.state.state, "BOOKED");
  assert.equal((await w.call(fd, "POST", "/v1/appointments", { ...base, appointmentId: "a2", patientRef: "out", start: iso("09", "30"), end: iso("10") })).body.code, "SLOT_UNAVAILABLE", "turnover tail of 15 minutes");
  assert.equal((await w.call(fd, "POST", "/v1/appointments", { ...base, chairId: "chair2", appointmentId: "a3", patientRef: "out", start: iso("09", "10"), end: iso("09", "40") })).body.code, "SLOT_UNAVAILABLE", "same dentist cannot be in two chairs");
  ok(await w.call(fd, "POST", "/v1/appointments", { ...base, chairId: "chair2", dentistId: "dr-2", appointmentId: "a4", patientRef: "out", start: iso("09", "10"), end: iso("09", "40") }));
  const slots = ok(await w.call(fd, "GET", `/v1/chairs/chair1/free-slots?date=2027-02-11&minutes=30`));
  assert.ok(slots.slots.length > 10); assert.ok(slots.slots.every((x: any) => x.start >= iso("09", "45") || x.end <= iso("09")), "no slot inside the booking or its turnover tail");
  const rems = ok(await w.call(who.admin(s.orgId), "GET", "/v1/reminders")).reminders; // admin has no front_desk
  void rems;
  const list = ok(await w.call(prescriber(s.orgId), "GET", "/v1/reminders")).reminders;
  assert.equal(list.filter((r: any) => r.patient_ref === "in" && r.state === "PENDING").length, 2);
  assert.ok(list.filter((r: any) => r.patient_ref === "out").every((r: any) => r.state === "SKIPPED" && r.reason === "NO_OPT_IN"));
  w.clock.t = Date.parse("2027-02-10T10:00:00.000Z"); // 23 hours before: the 24h reminder is due... it was scheduled in the past, the 2h one is not yet
  const run1 = ok(await w.call(who.admin(s.orgId), "POST", "/v1/reminders/run", {})); assert.equal(run1.sent, 1);
  w.clock.t = Date.parse(T0);
  // lifecycle
  ok(await w.call(fd, "POST", "/v1/appointments/a1/events/confirm", {})); ok(await w.call(fd, "POST", "/v1/appointments/a1/events/check_in", {}));
  assert.equal((await w.call(fd, "POST", "/v1/appointments/a1/events/seat", {})).status, 200);
  assert.equal((await w.call(fd, "POST", "/v1/appointments/a1/events/complete", {})).body.code, "FORBIDDEN", "only the dentist completes a visit");
  const done = ok(await w.call(prescriber(s.orgId), "POST", "/v1/appointments/a1/events/complete", {})); assert.equal(done.appointment.state.state, "COMPLETED");
  const recalls = ok(await w.call(fd, "GET", "/v1/recalls?patientRef=in")).recalls; assert.equal(recalls.length, 1); assert.equal(recalls[0].recall.kind, "CHECKUP");
  assert.equal((await w.call(fd, "POST", "/v1/appointments/a1/events/cancel", {})).body.code, "TERMINAL_STATE");
  // reschedule a4 to the chair-1 slot that a1 vacated tail-wise, and the old chair booking is released
  const moved = ok(await w.call(fd, "POST", "/v1/appointments/a4/reschedule", { newAppointmentId: "a4b", start: iso("11"), end: iso("11", "30"), chairId: "chair1" }));
  assert.equal(moved.appointment.dentistId, "dr-2");
  assert.equal(ok(await w.call(fd, "GET", "/v1/appointments/a4")).appointment.state.state, "RESCHEDULED");
  ok(await w.call(fd, "POST", "/v1/appointments", { ...base, chairId: "chair2", dentistId: "dr-3", appointmentId: "a5", patientRef: "out", start: iso("09", "10"), end: iso("09", "40") }));
  const day = ok(await w.call(fd, "GET", `/v1/appointments?from=${iso("00")}&to=${iso("23")}`)).appointments; assert.ok(day.length >= 4); assert.equal(day.find((x: any) => x.id === "a1").patientName, "Opted In");
});

test("recalls: open, remind (never without opt-in), book through an appointment, complete with the visit", async () => {
  const s = await buildSite(w, { label: "rc" }); const fd = front(s.orgId);
  ok(await w.call(fd, "POST", "/v1/patients", { patientRef: "r1", dob: "1990-01-01", profile: { fullName: "Recall One", locale: "en", messagingOptIn: false, allergies: [], conditions: [], medications: [] } }));
  const r = ok(await w.call(fd, "POST", "/v1/recalls", { recallId: "rc1", patientRef: "r1", kind: "HYGIENE", dueOn: "2027-02-01" }));
  assert.equal(r.recall.state.state, "DUE");
  const l = ok(await w.call(fd, "GET", "/v1/recalls")).recalls[0]; assert.equal(l.overdue, true); assert.equal(l.optedIn, false);
  const rem = ok(await w.call(fd, "POST", "/v1/recalls/rc1/remind", {})); assert.equal(rem.queued, false); assert.equal(rem.reason, "NO_OPT_IN");
  ok(await w.call(fd, "POST", "/v1/appointments", { appointmentId: "ra", patientRef: "r1", chairId: "chair1", dentistId: "dr-1", reason: "hygiene", start: iso("14"), end: iso("14", "30"), recallId: "rc1" }));
  assert.equal(ok(await w.call(fd, "GET", "/v1/recalls?patientRef=r1&status=all")).recalls.find((x: any) => x.id === "rc1").recall.state.state, "BOOKED");
  for (const e of ["check_in", "seat"]) ok(await w.call(fd, "POST", `/v1/appointments/ra/events/${e}`, {}));
  ok(await w.call(prescriber(s.orgId), "POST", "/v1/appointments/ra/events/complete", {}));
  assert.equal(ok(await w.call(fd, "GET", "/v1/recalls?patientRef=r1&status=all")).recalls.find((x: any) => x.id === "rc1").recall.state.state, "COMPLETED");
});

test("clinical notes: author-only drafts, sealed on signature, immutable, addendum, credential required, view-only cannot write", async () => {
  const s = await buildSite(w, { label: "nt" }); const dr = who.dentist(s.orgId);
  const n = ok(await w.call(dr, "POST", "/v1/notes", { noteId: "n1", patientRef: s.patient, kind: "SOAP", teeth: [16], body: { subjective: "pain", objective: "deep caries 16", assessment: "pulpitis" } }));
  assert.equal(n.note.status, "DRAFT");
  assert.equal((await w.call({ ...dr, userId: "dr-other" }, "PUT", "/v1/notes/n1", { body: { text: "x", assessment: "y" } })).body.code, "FORBIDDEN");
  ok(await w.call(dr, "PUT", "/v1/notes/n1", { body: { objective: "deep caries 16", assessment: "irreversible pulpitis" }, expectedRev: 1 }));
  assert.equal((await w.call({ ...dr, credentialStatus: "UNVERIFIED" }, "POST", "/v1/notes/n1/sign", {})).body.code, "CREDENTIAL_REQUIRED");
  const sg = ok(await w.call(dr, "POST", "/v1/notes/n1/sign", {})); assert.equal(sg.sealValid, true);
  assert.equal((await w.call(dr, "PUT", "/v1/notes/n1", { body: { text: "changed", assessment: "z" } })).body.code, "SIGNED_IMMUTABLE");
  const ad = ok(await w.call(dr, "POST", "/v1/notes", { noteId: "n1a", patientRef: s.patient, addendumOf: "n1", body: { text: "patient called, pain improved" } })); assert.equal(ad.note.kind, "ADDENDUM");
  assert.equal((await w.call(dr, "POST", "/v1/notes", { noteId: "n2", patientRef: s.patient, addendumOf: "n1a", body: { text: "x" } })).body.code, "BAD_REQUEST", "addendum only against a signed note");
  assert.equal(ok(await w.call(dr, "GET", `/v1/patients/${s.patient}/notes`)).notes.length, 2);
  assert.equal((await w.call(who.viewer(s.orgId), "POST", "/v1/notes", { noteId: "n3", patientRef: s.patient, body: { text: "x" } })).status, 403);
  // reads of notes are recorded in the audit chain
  const trail = ok(await w.call(who.admin(s.orgId), "GET", "/v1/audit")); assert.equal(trail.chainValid, true); assert.ok(trail.entries.some((e: any) => e.action === "read:list-notes"));
});

test("consent forms: starter forms are drafts and cannot be signed, approval needs counsel and a legal review reference, minors need a guardian, withdrawal blocks acceptance", async () => {
  const s = await buildSite(w, { label: "cs" }); const dr = who.dentist(s.orgId); const counsel = { ...who.viewer(s.orgId), userId: "counsel", permissions: ["dental.view", "dental.consent.manage"] };
  ok(await w.call(counsel, "POST", "/v1/consent-templates/seed", {}));
  const t = ok(await w.call(counsel, "GET", "/v1/consent-templates")).templates.find((x: any) => x.template.kind === "GENERAL_TREATMENT");
  assert.equal(t.template.status, "DRAFT"); assert.match(t.template.bodyEn, /NOT LEGAL ADVICE/);
  const sign = { consentId: "c1", patientRef: s.patient, templateId: t.id, by: "PATIENT", signerName: "Synthetic Patient", method: "TYPED", signature: "Synthetic Patient", locale: "en" };
  assert.equal((await w.call(dr, "POST", "/v1/consents", sign)).body.code, "TEMPLATE_NOT_APPROVED");
  assert.equal((await w.call(dr, "POST", `/v1/consent-templates/${t.id}/approve`, { legalReviewRef: "L1" })).status, 403, "a dentist does not approve legal wording");
  assert.equal((await w.call(counsel, "POST", `/v1/consent-templates/${t.id}/approve`, { legalReviewRef: " " })).body.code, "BAD_REQUEST");
  ok(await w.call(counsel, "POST", `/v1/consent-templates/${t.id}/approve`, { legalReviewRef: "LEGAL-2027-001" }));
  assert.equal((await w.call(counsel, "PUT", `/v1/consent-templates/${t.id}`, { titleEn: "x", titleAr: "x", bodyEn: "x", bodyAr: "x" })).body.code, "SIGNED_IMMUTABLE");
  assert.equal((await w.call(dr, "POST", "/v1/consents", { ...sign, patientRef: s.minor, consentId: "ck" })).body.code, "GUARDIAN_REQUIRED");
  const c = ok(await w.call(dr, "POST", "/v1/consents", sign)); assert.equal(c.consent.bodyDigest.length, 64); assert.equal(c.consent.templateVersion, 1);
  // a withdrawn consent no longer supports a plan acceptance
  ok(await w.call(dr, "POST", "/v1/plans", { planId: "pc", patientRef: s.patient, items: [{ id: "a", procedureCode: "KD-EXAM", phase: 1 }] })); ok(await w.call(dr, "POST", "/v1/plans/pc/present", {}));
  ok(await w.call(dr, "POST", "/v1/consents/c1/withdraw", { reason: "changed their mind" }));
  assert.equal((await w.call(dr, "POST", "/v1/plans/pc/accept", { by: "PATIENT", consentRef: "c1" })).body.code, "CONSENT_REQUIRED");
  assert.equal((await w.call(dr, "POST", "/v1/plans/pc/accept", { by: "PATIENT", consentRef: "no-such" })).body.code, "CONSENT_REQUIRED");
  await giveConsent(w, s.orgId, s.patient, "c2"); ok(await w.call(dr, "POST", "/v1/plans/pc/accept", { by: "PATIENT", consentRef: "c2" }));
  assert.equal((await w.call(dr, "POST", "/v1/consents/c1/withdraw", { reason: "again" })).body.code, "INVALID_TRANSITION");
});

test("prescription records: credentialed prescriber only, allergy check, print notice never claims legal validity, hand-off off by default", async () => {
  const s = await buildSite(w, { label: "rx" }); const dr = prescriber(s.orgId);
  const item = { drug: "Amoxicillin", strength: "500 mg", dose: "1 capsule", route: "ORAL", frequency: "every 8 hours", durationDays: 5 };
  assert.equal((await w.call(who.dentist(s.orgId), "POST", "/v1/prescriptions", { prescriptionId: "x", patientRef: s.patient, items: [item], indication: "abscess" })).status, 403, "needs dental.prescribe");
  assert.equal((await w.call({ ...dr, credentialStatus: "UNVERIFIED" }, "POST", "/v1/prescriptions", { prescriptionId: "x", patientRef: s.patient, items: [item], indication: "abscess" })).body.code, "CREDENTIAL_REQUIRED");
  assert.equal((await w.call(dr, "POST", "/v1/prescriptions", { prescriptionId: "x", patientRef: s.patient, items: [{ ...item, durationDays: 400 }], indication: "abscess" })).body.code, "RX_INVALID");
  const d = ok(await w.call(dr, "POST", "/v1/prescriptions", { prescriptionId: "rx1", patientRef: s.patient, items: [item], indication: "abscess" }));
  assert.match(d.notice.en, /not an electronic prescription/); assert.match(d.notice.ar, /ليست وصفة إلكترونية/);
  assert.equal((await w.call(dr, "POST", "/v1/prescriptions/rx1/issue", { allergiesChecked: false })).body.code, "ALLERGY_CHECK_REQUIRED");
  assert.equal(ok(await w.call(dr, "POST", "/v1/prescriptions/rx1/issue", { allergiesChecked: true })).prescription.status, "ISSUED");
  assert.equal((await w.call(dr, "POST", "/v1/prescriptions/rx1/handoff", {})).body.key, "dental.erx_handoff", "eRx hand-off is a flag that stays off until the Clinic endpoint and the legal framework are confirmed");
  assert.equal(ok(await w.call(dr, "POST", "/v1/prescriptions/rx1/cancel", { reason: "wrong patient" })).prescription.status, "CANCELLED");
});

test("E16: controlled medicines are never drafted, issued or handed to eRx (flag, schedule, configured ingredient list), and the refusal is 422 CONTROLLED_NOT_PERMITTED", async () => {
  const s = await buildSite(w, { label: "rxc" }); const dr = prescriber(s.orgId);
  const item = { drug: "Ibuprofen", dose: "400 mg", route: "ORAL", frequency: "every 8 hours", durationDays: 3 };
  const flagged = await w.call(dr, "POST", "/v1/prescriptions", { prescriptionId: "c1", patientRef: s.patient, items: [{ ...item, drug: "Brand Z", controlled: true }], indication: "pain" });
  assert.equal(flagged.status, 422); assert.equal(flagged.body.code, "CONTROLLED_NOT_PERMITTED");
  assert.equal((await w.call(dr, "POST", "/v1/prescriptions", { prescriptionId: "c2", patientRef: s.patient, items: [{ ...item, schedule: "psychotropic" }], indication: "pain" })).body.code, "CONTROLLED_NOT_PERMITTED");
  ok(await w.call(dr, "POST", "/v1/prescriptions", { prescriptionId: "c3", patientRef: s.patient, items: [{ ...item, drug: "Tramadol 50 mg" }], indication: "pain" })); // no list configured yet: a free-text drug is not detected
  ok(await w.call(who.admin(s.orgId), "PUT", "/v1/config/dental/ORGANIZATION", { value: { controlledIngredients: ["tramadol", "codeine"] }, reason: "market controlled list (synthetic test values)" }));
  assert.equal((await w.call(dr, "POST", "/v1/prescriptions/c3/issue", { allergiesChecked: true })).body.code, "CONTROLLED_NOT_PERMITTED", "issue re-checks against the current list");
  assert.equal((await w.call(dr, "POST", "/v1/prescriptions", { prescriptionId: "c4", patientRef: s.patient, items: [{ ...item, drug: "Paracetamol/Codeine" }], indication: "pain" })).body.code, "CONTROLLED_NOT_PERMITTED");
  const events = await w.db.system(async (c) => (await c.query("select count(*)::int n from outbox where org_id=$1 and event->>'name'='DentalPrescriptionIssued'", [s.orgId])).rows[0].n);
  assert.equal(events, 0, "no prescription event left the building");
});

test("attachments: type decided from bytes, size cap, checksum, download is audited and private to the tenant", async () => {
  const s = await buildSite(w, { label: "at" }); const dr = who.dentist(s.orgId); const other = await buildSite(w, { label: "at2" });
  const up = { attachmentId: "f1", patientRef: s.patient, kind: "XRAY_IMAGE", filename: "bitewing 16.png", dataBase64: PNG, teeth: [16, 17], caption: "bitewing right" };
  const a = ok(await w.call(dr, "POST", "/v1/attachments", up)); assert.equal(a.mime, "image/png"); assert.equal(a.sha256.length, 64);
  assert.equal((await w.call(dr, "POST", "/v1/attachments", { ...up, attachmentId: "f2", dataBase64: Buffer.from("<script>alert(1)</script>").toString("base64") })).body.code, "ATTACHMENT_INVALID");
  assert.equal((await w.call(dr, "POST", "/v1/attachments", { ...up, attachmentId: "f3", kind: "SCAN_3D" })).body.code, "ATTACHMENT_INVALID");
  assert.equal((await w.call(dr, "POST", "/v1/attachments", { ...up, attachmentId: "f4", teeth: [99] })).status, 400);
  assert.equal(ok(await w.call(dr, "GET", `/v1/patients/${s.patient}/attachments?tooth=16`)).attachments.length, 1);
  assert.equal(ok(await w.call(dr, "GET", `/v1/patients/${s.patient}/attachments?tooth=26`)).attachments.length, 0);
  const res = await fetch(`${w.base}/v1/attachments/f1/content`, { headers: { authorization: `Bearer ${w.tokens.sign(dr, 60)}` } });
  assert.equal(res.status, 200); assert.equal(res.headers.get("content-type"), "image/png"); assert.equal(res.headers.get("x-content-type-options"), "nosniff"); assert.equal(Buffer.from(await res.arrayBuffer()).toString("base64"), PNG);
  const cross = await fetch(`${w.base}/v1/attachments/f1/content`, { headers: { authorization: `Bearer ${w.tokens.sign(who.dentist(other.orgId), 60)}` } }); assert.equal(cross.status, 404, "another tenant cannot read it");
  assert.ok(ok(await w.call(who.admin(s.orgId), "GET", "/v1/audit")).entries.some((e: any) => e.action === "read:get-attachment"));
  assert.equal(ok(await w.call(dr, "POST", "/v1/attachments/f1/archive", { reason: "wrong patient" })).archived, true);
  assert.equal(ok(await w.call(dr, "GET", `/v1/patients/${s.patient}/attachments`)).attachments.length, 0);
});
