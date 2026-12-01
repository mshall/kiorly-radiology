import test from "node:test";
import assert from "node:assert/strict";
import {
  appointmentEvent, appointmentMachine, bookAppointment, dentistConflicts, freeSlots, draftNote, editNote, signNote, verifyNoteSeal, approveTemplate, signConsent, withdrawConsent, consentSupports,
  digestOfTemplate, STARTER_CONSENT_TEMPLATES, draftRx, issueRx, cancelRx, RX_NOTICE, draftInvoice, issueInvoice, recordReceipt, invoiceState, balance, voidInvoice, linesFromPlan, draftClaim, claimEvent,
  claimMachine, validateFeeSchedule, PROCEDURES, openRecall, recallEvent, dueDateAfter, appointmentReminders, mayMessage, isOverdue, checkAttachment, sniffMime, validateProfile, alertsOf, patientPlanView, draftPlan, ageYearsAt,
} from "../src/index.ts";
import type { ConsentTemplate, Invoice } from "../src/index.ts";
import { checkMachine } from "@kiorly/vertical-framework";

const o = (key: string) => ({ key, actor: "u1", at: "2027-02-10T08:00:00.000Z" });
const T = "2027-02-10T08:00:00.000Z";

test("appointment machine is well formed; terminal states stay terminal; dentist double-booking is refused", () => {
  assert.deepEqual(checkMachine(appointmentMachine, ["BOOKED", "CONFIRMED", "CHECKED_IN", "IN_CHAIR", "COMPLETED", "NO_SHOW", "CANCELLED", "RESCHEDULED"]), []);
  let a = bookAppointment({ id: "a1", patientRef: "p", chairId: "c1", dentistId: "d1", start: "2027-02-11T09:00:00Z", end: "2027-02-11T09:30:00Z", reason: "checkup" });
  for (const [e, k] of [["confirm", "1"], ["check_in", "2"], ["seat", "3"], ["complete", "4"]] as const) a = appointmentEvent(a, e, o(k));
  assert.equal(a.state.state, "COMPLETED");
  assert.throws(() => appointmentEvent(a, "cancel", o("5")), /terminal/);
  assert.throws(() => bookAppointment({ id: "x", patientRef: "p", chairId: "c", dentistId: "d", start: "2027-02-11T10:00:00Z", end: "2027-02-11T09:00:00Z", reason: "r" }), /ends after/);
  assert.throws(() => appointmentEvent(bookAppointment({ id: "y", patientRef: "p", chairId: "c", dentistId: "d", start: T, end: "2027-02-10T09:00:00Z", reason: "r" }), "seat", o("1")), /not allowed/);
  assert.deepEqual(dentistConflicts([{ id: "a1", dentistId: "d1", start: "2027-02-11T09:00:00Z", end: "2027-02-11T10:00:00Z" }], { id: "a2", dentistId: "d1", start: "2027-02-11T09:30:00Z", end: "2027-02-11T10:30:00Z" }), ["a1"]);
  assert.deepEqual(dentistConflicts([{ id: "a1", dentistId: "d1", start: "2027-02-11T09:00:00Z", end: "2027-02-11T10:00:00Z" }], { id: "a2", dentistId: "d2", start: "2027-02-11T09:30:00Z", end: "2027-02-11T10:30:00Z" }), []);
});

test("free slots respect bookings and the turnover tail", () => {
  const b = [{ chairId: "c1", appointmentRef: "a", start: "2027-02-11T09:00:00.000Z", end: "2027-02-11T10:00:00.000Z" }];
  const s = freeSlots(b, "2027-02-11T09:00:00.000Z", "2027-02-11T12:00:00.000Z", 30, 15);
  assert.equal(s[0]?.start, "2027-02-11T10:15:00.000Z");
  assert.ok(s.every((x) => Date.parse(x.start) >= Date.parse("2027-02-11T10:15:00.000Z")));
  assert.equal(freeSlots([], "2027-02-11T09:00:00.000Z", "2027-02-11T10:00:00.000Z", 60, 0).length, 1);
  assert.throws(() => freeSlots([], T, T, 0, 0), /positive/);
});

test("clinical notes: draft editable by author only, signed is sealed and immutable, seal verifies and detects tampering", () => {
  const n = draftNote({ id: "n1", patientRef: "p", kind: "SOAP", body: { subjective: "pain", objective: "caries 16 O", assessment: "irreversible pulpitis" }, author: "d1", at: T, teeth: [16] });
  assert.throws(() => editNote(n, { text: "x" }, undefined, "d2"), /author/);
  const e = editNote(n, { objective: "caries 16 O", assessment: "reversible" }, undefined, "d1");
  const s = signNote(e, "d1", T);
  assert.ok(verifyNoteSeal(s));
  assert.equal(verifyNoteSeal({ ...s, body: { ...s.body, assessment: "changed" } }), false);
  assert.throws(() => editNote(s, { text: "x" }, undefined, "d1"), /addendum/);
  assert.throws(() => signNote(s, "d1", T), /already signed/);
  assert.throws(() => draftNote({ id: "n2", patientRef: "p", kind: "SOAP", body: { subjective: "only" }, author: "d1", at: T }), /objective or assessment/);
  assert.throws(() => draftNote({ id: "n3", patientRef: "p", kind: "PROGRESS", body: { text: "  " }, author: "d1", at: T }), /empty/);
});

test("consent: starter forms are drafts and cannot be signed; approval needs a legal review reference; minors need a guardian; withdrawal ends support", () => {
  const draft: ConsentTemplate = { id: "t1", kind: "EXTRACTION_SURGERY", version: 1, ...STARTER_CONSENT_TEMPLATES[3]!, status: "DRAFT" };
  const base = { id: "c1", patientRef: "p", patientIsMinor: false, by: "PATIENT" as const, signerName: "Test Patient", method: "TYPED" as const, signature: "Test Patient", locale: "en" as const, at: T };
  assert.throws(() => signConsent(draft, base), /approved by legal review/);
  assert.throws(() => approveTemplate(draft, "admin", " ", T), /legal review/);
  const t = approveTemplate(draft, "admin", "LEGAL-2027-01", T);
  assert.equal(t.status, "APPROVED");
  assert.throws(() => signConsent(t, { ...base, patientIsMinor: true }), /guardian/);
  assert.throws(() => signConsent(t, { ...base, by: "GUARDIAN", patientIsMinor: true }), /guardian reference/);
  const c = signConsent(t, base);
  assert.equal(c.bodyDigest, digestOfTemplate(t));
  assert.equal(c.signatureDigest.length, 64);
  assert.deepEqual(consentSupports(c, "p"), { ok: true });
  assert.equal(consentSupports(c, "other").reason, "CONSENT_OTHER_PATIENT");
  assert.equal(consentSupports(undefined, "p").reason, "CONSENT_NOT_FOUND");
  assert.equal(consentSupports({ ...c, planId: "A" }, "p", { planId: "B" }).reason, "CONSENT_OTHER_PLAN");
  const w = withdrawConsent(c, "patient changed their mind", T);
  assert.equal(consentSupports(w, "p").reason, "CONSENT_WITHDRAWN");
  assert.throws(() => withdrawConsent(w, "again", T), /already/);
  assert.ok(STARTER_CONSENT_TEMPLATES.every((x) => /not legal advice|ليست استشارة/i.test(x.bodyEn + x.bodyAr)));
});

test("prescription: record and print only; allergy check required; never claims to be an electronic or valid prescription", () => {
  const item = { drug: "Amoxicillin", dose: "500 mg", route: "ORAL" as const, frequency: "every 8 hours", durationDays: 5 };
  assert.throws(() => draftRx({ id: "r", patientRef: "p", prescriberId: "d", items: [], indication: "x", at: T }), /medicine/);
  assert.throws(() => draftRx({ id: "r", patientRef: "p", prescriberId: "d", items: [{ ...item, durationDays: 200 }], indication: "x", at: T }), /duration/);
  const r = draftRx({ id: "r", patientRef: "p", prescriberId: "d", items: [item], indication: "dental abscess", at: T });
  assert.throws(() => issueRx(r, false, T), /allergy/);
  const i = issueRx(r, true, T); assert.equal(i.status, "ISSUED");
  assert.throws(() => issueRx(i, true, T), /cannot be issued/);
  assert.equal(cancelRx(i, "wrong patient", T).status, "CANCELLED");
  assert.match(RX_NOTICE.en, /not an electronic prescription/); assert.match(RX_NOTICE.en, /no legal validity/);
  assert.doesNotMatch(RX_NOTICE.en, /valid electronic|legally valid prescription issued/i);
});

const plan = () => draftPlan({ id: "pl", patientRef: "p", items: [{ id: "i1", procedureCode: "KD-EXAM", phase: 1 }, { id: "i2", procedureCode: "KD-FILL-COMP", phase: 1, tooth: 16, surfaces: ["O"] }, { id: "i3", procedureCode: "KD-CROWN", phase: 2, tooth: 26 }] });
test("invoice math, receipts, refunds, void rules; missing price blocks invoicing", () => {
  const p = plan();
  assert.throws(() => linesFromPlan(p, ["i1", "i2"], { "KD-EXAM": 30000 }), /no price configured for KD-FILL-COMP/);
  const lines = linesFromPlan(p, ["i1", "i2"], { "KD-EXAM": 30000, "KD-FILL-COMP": 80000 });
  let inv: Invoice = draftInvoice({ id: "inv1", number: "INV-1", patientRef: "p", currency: "EGP", lines, at: T, by: "u" });
  assert.throws(() => recordReceipt(inv, { id: "r1", kind: "PAYMENT", amountMinor: 1, method: "CASH", at: T, by: "u", key: "k1" }), /issued invoice/);
  inv = issueInvoice(inv, T); assert.equal(balance(inv), 110000); assert.equal(invoiceState(inv), "UNPAID");
  inv = recordReceipt(inv, { id: "r1", kind: "PAYMENT", amountMinor: 50000, method: "CASH", at: T, by: "u", key: "k1" });
  assert.equal(recordReceipt(inv, { id: "r1b", kind: "PAYMENT", amountMinor: 50000, method: "CASH", at: T, by: "u", key: "k1" }).receipts.length, 1, "same key is idempotent");
  assert.equal(invoiceState(inv), "PARTIALLY_PAID");
  assert.throws(() => recordReceipt(inv, { id: "r2", kind: "PAYMENT", amountMinor: 60001, method: "CARD", at: T, by: "u", key: "k2" }), /more than the balance/);
  inv = recordReceipt(inv, { id: "r2", kind: "PAYMENT", amountMinor: 60000, method: "CARD", at: T, by: "u", key: "k2" }); assert.equal(invoiceState(inv), "PAID");
  assert.throws(() => recordReceipt(inv, { id: "r3", kind: "REFUND", amountMinor: 110001, method: "CASH", at: T, by: "u", key: "k3" }), /more than was paid/);
  assert.throws(() => voidInvoice(inv, "x"), /refund every receipt/);
  assert.throws(() => draftInvoice({ id: "i", number: "n", patientRef: "p", currency: "EGP", lines: [], at: T, by: "u" }), /at least one line/);
  assert.throws(() => draftInvoice({ id: "i", number: "n", patientRef: "p", currency: "EGP", lines: [{ id: "L1", code: "KD-EXAM", qty: 1, unitMinor: 100, discountMinor: 200 }], at: T, by: "u" }), /discount/);
});

test("insurance claim machine: submit, partial approval, denial needs a reason, settle never exceeds approval; claims come from issued invoices only", () => {
  assert.deepEqual(claimMachine.initial, "DRAFT");
  const lines = linesFromPlan(plan(), ["i1"], { "KD-EXAM": 30000 });
  const draft = draftInvoice({ id: "inv", number: "N", patientRef: "p", currency: "EGP", lines, at: T, by: "u" });
  assert.throws(() => draftClaim(draft, { id: "c", payerId: "py", memberId: "m", at: T }), /issued invoices/);
  const inv = issueInvoice(draft, T);
  assert.throws(() => draftClaim(inv, { id: "c", payerId: "py", memberId: "", at: T }), /member id/);
  let c = draftClaim(inv, { id: "c", payerId: "py", memberId: "M1", at: T });
  c = claimEvent(c, "submit", o("a"));
  assert.throws(() => claimEvent(c, "deny", o("b")), /reason/);
  c = claimEvent(c, "deny", o("b"), { reason: "not covered" }); assert.equal(c.deniedReason, "not covered");
  c = claimEvent(c, "resubmit", o("c"));
  assert.throws(() => claimEvent(c, "approve_part", o("d"), { approvedMinor: 30000 }), /partial/);
  c = claimEvent(c, "approve_part", o("d"), { approvedMinor: 20000 });
  assert.throws(() => claimEvent(c, "settle", o("e"), { paidMinor: 20001 }), /exceed/);
  c = claimEvent(c, "settle", o("e"), { paidMinor: 20000 }); assert.equal(c.state.state, "PAID");
});

test("fee schedule validation: only known codes, whole minor units", () => {
  const codes = PROCEDURES.map((p) => p.code);
  assert.deepEqual(validateFeeSchedule({ currency: "EGP", pricesMinor: { "KD-EXAM": 100 }, externalCodes: { "KD-EXAM": "D0150" } }, codes), []);
  assert.ok(validateFeeSchedule({ currency: "egp", pricesMinor: { NOPE: 1.5 } }, codes).length >= 3);
});

test("recall and reminders: intervals, machine, overdue, reminder times, opt-in only", () => {
  assert.equal(dueDateAfter("2027-02-10T00:00:00Z", "POST_OP"), "2027-02-17");
  assert.equal(dueDateAfter("2027-02-10T00:00:00Z", "CHECKUP", { CHECKUP: 30 }), "2027-03-12");
  assert.throws(() => dueDateAfter(T, "CHECKUP", { CHECKUP: 0 }), /interval/);
  let r = openRecall({ id: "r", patientRef: "p", kind: "CHECKUP", dueOn: "2027-02-01" });
  assert.ok(isOverdue(r, "2027-02-10"));
  r = recallEvent(r, "contact", o("1")); r = recallEvent(r, "contact", o("2")); assert.equal(r.contactAttempts, 2);
  r = recallEvent(r, "book", o("3"), "a1"); assert.equal(r.appointmentId, "a1"); assert.equal(isOverdue(r, "2027-02-10"), false);
  r = recallEvent(r, "complete", o("4")); assert.throws(() => recallEvent(r, "cancel", o("5")), /terminal/);
  assert.equal(appointmentReminders("2027-02-10T11:00:00Z", T).length, 1, "24h before is already past; 2h before is kept");
  assert.equal(appointmentReminders("2027-02-12T09:00:00Z", T).length, 2);
  assert.equal(mayMessage({ messagingOptIn: true }), true); assert.equal(mayMessage({}), false); assert.equal(mayMessage(undefined), false);
});

test("attachments: type decided from the bytes, kind must match, size cap, DICOM and STL recognised", () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);
  assert.equal(checkAttachment("XRAY_IMAGE", "image/png", png).mime, "image/png");
  assert.throws(() => checkAttachment("XRAY_IMAGE", "image/jpeg", png), /does not match/);
  assert.throws(() => checkAttachment("SCAN_3D", "", png), /cannot be/);
  assert.throws(() => checkAttachment("DOCUMENT", "", Buffer.from("<script>alert(1)</script>")), /unsupported/);
  assert.throws(() => checkAttachment("DOCUMENT", "", Buffer.alloc(0)), /empty/);
  assert.throws(() => checkAttachment("PHOTO", "", Buffer.concat([png, Buffer.alloc(7 * 1024 * 1024)])), /at most 6 MB/);
  const dcm = Buffer.concat([Buffer.alloc(128), Buffer.from("DICM"), Buffer.alloc(8)]); assert.equal(sniffMime(dcm), "application/dicom");
  assert.equal(sniffMime(Buffer.from("solid cube\nendsolid")), "model/stl");
  assert.equal(sniffMime(Buffer.from("%PDF-1.7 x")), "application/pdf");
});

test("patient profile, alerts, age and the patient's plan view (no internal notes; price only when every item is priced)", () => {
  const p = { fullName: "Test Patient", phone: "+201000000000", locale: "ar" as const, messagingOptIn: true, allergies: ["penicillin"], conditions: ["diabetes"], medications: [], anticoagulant: true };
  assert.deepEqual(validateProfile(p), []);
  assert.ok(validateProfile({ ...p, fullName: "", phone: "abc" }).length === 2);
  assert.deepEqual(alertsOf(p).map((a) => a.kind), ["ALLERGY", "ANTICOAGULANT", "CONDITION"]);
  assert.equal(ageYearsAt("2000-03-01", "2027-02-28T00:00:00Z"), 26);
  const pl = plan(); pl.items[1]!.note = "internal: patient nervous";
  const v = patientPlanView(pl, { currency: "EGP", pricesMinor: { "KD-EXAM": 100, "KD-FILL-COMP": 200 } });
  assert.equal(v.totalMinor, null); assert.equal(v.phases.length, 2);
  assert.ok(!JSON.stringify(v).includes("internal"));
  assert.equal(patientPlanView(pl, { currency: "EGP", pricesMinor: { "KD-EXAM": 100, "KD-FILL-COMP": 200, "KD-CROWN": 700 } }).totalMinor, 1000);
});
