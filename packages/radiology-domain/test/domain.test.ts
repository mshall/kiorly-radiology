import test from "node:test";
import assert from "node:assert/strict";
import { VerticalRegistry, runConformance, resolveOperatingMode } from "@kiorly/vertical-framework";
import type { OperatingContext } from "@kiorly/vertical-framework";
import {
  applyEvent, newTracked, referralMachine, bookingMachine, examMachine, reportMachine, paymentMachine, allowedEvents, DomainError,
  HmacAttestor, issueReferral, receiveExternalPaperReferral, confirmExternalManually, verifyReference, claimReferral, cancelReferral, amendReferral, recordFulfilment, expireIfDue, disclose,
  modalityOffering, selfBookingAllowed, MODALITIES, evaluateScreening, recordScreeningDecision, checkSlot, SlotLedger,
  createReport, saveDraft, signReport, releaseReport, verifySeal, startRevision, applySignedRevision, submitForReview, confirmAiReviewed,
  raiseCriticalFinding, acknowledgeCritical, escalationDue, canStartExamination, canReleaseReport, buildEvent, RADIOLOGY_EVENTS, Inbox,
  SimulatedPacs, ingestInstance, reconcileStudy, nextAccession, integrity, radiologyManifest, KRE_MODULES, SHARED_ENGINE_PORTS,
} from "../src/index.ts";
import type { ReferralDocument, Signer, ReportContent, Equipment } from "../src/index.ts";

const SECRET = "x".repeat(40);
const att = new HmacAttestor(SECRET);
const T0 = "2027-01-10T08:00:00.000Z";
const T1 = "2027-01-10T09:00:00.000Z";
const FUTURE = "2027-02-10T08:00:00.000Z";
const code = (e: unknown) => (e instanceof DomainError ? e.code : "NOT_DOMAIN_ERROR");

const doc = (over: Partial<ReferralDocument> = {}): ReferralDocument => ({
  referralId: "ref-1", version: 1, patientKey: "pat-1",
  referrer: { practitionerId: "dr-1", organizationId: "org-clinic", credentialStatus: "VERIFIED" },
  source: "KIORLY_CLINIC",
  items: [{ itemId: "i1", modality: "MRI", procedureCode: "MRI-KNEE", bodyRegion: "KNEE", laterality: "LEFT", fulfilledByExamIds: [] }, { itemId: "i2", modality: "XRAY", procedureCode: "XR-CHEST", bodyRegion: "CHEST", fulfilledByExamIds: [] }],
  clinicalIndication: "synthetic indication", priority: "ROUTINE", createdAt: T0, expiresAt: FUTURE, ...over,
});
const meta = (k: string) => ({ key: k, actor: "u1", at: T0 });

// ---------- state machines ----------
test("five separate machines exist and share no state names that collide in meaning", () => {
  assert.equal(new Set([referralMachine.name, bookingMachine.name, examMachine.name, reportMachine.name, paymentMachine.name]).size, 5);
  for (const m of [referralMachine, bookingMachine, examMachine, reportMachine, paymentMachine]) {
    for (const [from, evs] of Object.entries(m.transitions)) {
      assert.ok(!m.terminal.includes(from as never), `${m.name}: terminal ${from} has outgoing transitions`);
      for (const to of Object.values(evs as Record<string, string>)) assert.ok(to in m.transitions || m.terminal.includes(to as never), `${m.name}: dead end ${to}`);
    }
  }
});

test("transitions: valid, invalid, terminal, idempotent replay, version conflict", () => {
  let b = newTracked(bookingMachine, "b1");
  b = applyEvent(bookingMachine, b, "confirm", meta("k1")).entity;
  assert.equal(b.state, "CONFIRMED");
  const again = applyEvent(bookingMachine, b, "confirm", meta("k1"));
  assert.equal(again.replayed, true); assert.equal(again.entity.version, b.version);
  assert.throws(() => applyEvent(bookingMachine, b, "complete", meta("k2")), (e) => code(e) === "INVALID_TRANSITION");
  assert.throws(() => applyEvent(bookingMachine, b, "check_in", { ...meta("k3"), expectedVersion: 0 }), (e) => code(e) === "VERSION_CONFLICT");
  assert.throws(() => applyEvent(bookingMachine, b, "check_in", { ...meta(""), }), (e) => code(e) === "IDEMPOTENCY_KEY_REQUIRED");
  const c = applyEvent(bookingMachine, b, "cancel", meta("k4")).entity;
  assert.throws(() => applyEvent(bookingMachine, c, "confirm", meta("k5")), (e) => code(e) === "TERMINAL_STATE");
  assert.throws(() => applyEvent(examMachine, b as never, "start", meta("k6")), (e) => code(e) === "WRONG_MACHINE");
  assert.deepEqual(allowedEvents(bookingMachine, "REQUESTED").sort(), ["cancel", "confirm", "reject"]);
});

test("concurrency: two writers on the same version, only one wins", () => {
  const b = applyEvent(bookingMachine, newTracked(bookingMachine, "b"), "confirm", meta("a")).entity;
  const w1 = applyEvent(bookingMachine, b, "check_in", { ...meta("w1"), expectedVersion: b.version });
  assert.equal(w1.entity.state, "CHECKED_IN");
  // the second writer still holds the old version and must lose
  assert.throws(() => applyEvent(bookingMachine, w1.entity, "mark_no_show", { ...meta("w2"), expectedVersion: b.version }), (e) => code(e) === "VERSION_CONFLICT");
});

test("exam exception flows: breakdown, incomplete, repeat, QC fail, transfer failure retry, identity mismatch, duplicate", () => {
  const run = (events: [string, string][]) => events.reduce((e, [ev, k]) => applyEvent(examMachine, e, ev as never, meta(k)).entity, newTracked(examMachine, "e"));
  assert.equal(run([["clear_screening", "1"], ["schedule_equipment", "2"], ["equipment_breakdown", "3"], ["schedule_equipment", "4"]]).state, "SCHEDULED_ON_EQUIPMENT");
  assert.equal(run([["clear_screening", "1"], ["schedule_equipment", "2"], ["start", "3"], ["mark_incomplete", "4"], ["order_repeat", "5"], ["schedule_equipment", "6"]]).state, "SCHEDULED_ON_EQUIPMENT");
  assert.equal(run([["clear_screening", "1"], ["schedule_equipment", "2"], ["start", "3"], ["complete_acquisition", "4"], ["transfer_failed", "5"], ["retry_transfer", "6"], ["images_received", "7"], ["qc_fail", "8"], ["order_repeat", "9"]]).state, "REPEAT_REQUIRED");
  assert.equal(run([["clear_screening", "1"], ["flag_identity_mismatch", "2"], ["resolve_identity", "3"]]).state, "AWAITING_SCREENING");
  assert.equal(run([["mark_duplicate", "1"]]).state, "DUPLICATE");
  assert.equal(run([["hold_screening", "1"], ["reject", "2"]]).state, "REJECTED_BY_CLINICIAN");
  assert.throws(() => run([["start", "1"]]), (e) => code(e) === "INVALID_TRANSITION"); // cannot start before screening and scheduling
});

test("payment machine: failure, retry, insurance rejection, partial refund; no clinical state is reachable from payment", () => {
  const run = (events: [string, string][]) => events.reduce((e, [ev, k]) => applyEvent(paymentMachine, e, ev as never, meta(k)).entity, newTracked(paymentMachine, "p"));
  assert.equal(run([["payment_failed", "1"], ["retry", "2"], ["pay_full", "3"], ["refund_part", "4"], ["refund_part", "5"], ["refund_full", "6"]]).state, "REFUNDED");
  assert.equal(run([["submit_insurance", "1"], ["insurance_reject", "2"], ["retry", "3"]]).state, "UNPAID");
  assert.throws(() => run([["refund_full", "1"]]), (e) => code(e) === "INVALID_TRANSITION");
});

// ---------- referral ----------
test("attestor fails closed without a real secret", () => {
  assert.throws(() => new HmacAttestor(undefined), (e) => code(e) === "ATTESTOR_SECRET_MISSING");
  assert.throws(() => new HmacAttestor("short"), (e) => code(e) === "ATTESTOR_SECRET_MISSING");
});

test("issue: unverified, expired, suspended referrers and empty referrals are refused", () => {
  for (const s of ["UNVERIFIED", "EXPIRED", "REJECTED", "SUSPENDED"] as const)
    assert.throws(() => issueReferral(doc({ referrer: { practitionerId: "d", organizationId: "o", credentialStatus: s } }), att, "u", T0), (e) => code(e) === "REFERRER_NOT_VERIFIED");
  assert.throws(() => issueReferral(doc({ items: [] }), att, "u", T0), (e) => code(e) === "NO_ITEMS");
  assert.throws(() => issueReferral(doc({ expiresAt: T0 }), att, "u", T0), (e) => code(e) === "ALREADY_EXPIRED");
  assert.throws(() => issueReferral(doc({ source: "EXTERNAL_PAPER" }), att, "u", T0), (e) => code(e) === "NOT_A_DIGITAL_SOURCE");
});

test("verify: valid reference; every failure looks identical publicly", () => {
  const { record, secureReference } = issueReferral(doc(), att, "dr-1", T0);
  assert.equal(record.referenceHash === secureReference, false, "reference is stored hashed only");
  assert.deepEqual(verifyReference(record, secureReference, att, T1).public, { valid: true });
  const bad = verifyReference(record, "wrong", att, T1); assert.deepEqual(bad.public, { valid: false }); assert.equal(bad.internal, "UNKNOWN_REFERENCE");
  assert.deepEqual(verifyReference(undefined, secureReference, att, T1).public, { valid: false });
  const expired = verifyReference(record, secureReference, att, "2027-03-01T00:00:00.000Z");
  assert.deepEqual(expired.public, bad.public); assert.equal(expired.internal, "EXPIRED");
});

test("tamper: changing the document or the attestation is detected", () => {
  const { record, secureReference } = issueReferral(doc(), att, "dr-1", T0);
  const t1 = { ...record, document: { ...record.document, clinicalIndication: "altered" } };
  assert.equal(verifyReference(t1, secureReference, att, T1).internal, "TAMPERED");
  const t2 = { ...record, document: { ...record.document, items: record.document.items.map((i) => ({ ...i, modality: "CT" })) } };
  assert.equal(verifyReference(t2, secureReference, att, T1).internal, "TAMPERED");
  const t3 = { ...record, attestation: "0".repeat(64) };
  assert.equal(verifyReference(t3, secureReference, att, T1).internal, "BAD_ATTESTATION");
  const other = new HmacAttestor("y".repeat(40));
  assert.equal(verifyReference(record, secureReference, other, T1).internal, "BAD_ATTESTATION");
  // fulfilment bookkeeping is not part of the signed view
  const f = recordFulfilment(claimReferral(record, secureReference, att, { organizationId: "rad", actor: "r1" }, true, T1).record, "i1", "exam-1", "r1", T1);
  assert.equal(verifyReference(f, secureReference, att, T1).public.valid, true);
});

test("a QR alone never discloses clinical content; claim needs patient proof and binds to one organisation", () => {
  const { record, secureReference } = issueReferral(doc(), att, "dr-1", T0);
  assert.throws(() => claimReferral(record, secureReference, att, { organizationId: "rad-A", actor: "r" }, false, T1), (e) => code(e) === "PATIENT_PROOF_REQUIRED");
  assert.throws(() => claimReferral(record, "forged", att, { organizationId: "rad-A", actor: "r" }, true, T1), (e) => code(e) === "REFERRAL_NOT_VALID");
  const a = claimReferral(record, secureReference, att, { organizationId: "rad-A", actor: "r" }, true, T1);
  assert.equal(a.record.status.state, "VERIFIED"); assert.equal(a.disclosure.trust, "DIGITAL_ATTESTED");
  assert.ok(!JSON.stringify(a.disclosure).includes("patientKey"));
  const re = claimReferral(a.record, secureReference, att, { organizationId: "rad-A", actor: "r" }, true, T1);
  assert.equal(re.record.status.version, a.record.status.version, "re-claim by the same organisation is idempotent");
  assert.throws(() => claimReferral(a.record, secureReference, att, { organizationId: "rad-B", actor: "x" }, true, T1), (e) => code(e) === "ALREADY_CLAIMED");
});

test("cancel revokes the reference immediately; amendment supersedes and rotates the reference", () => {
  const { record, secureReference } = issueReferral(doc(), att, "dr-1", T0);
  const c = cancelReferral(record, "dr-1", "wrong patient", T1);
  assert.equal(verifyReference(c, secureReference, att, T1).internal, "REVOKED_REFERENCE");
  assert.throws(() => cancelReferral(record, "dr-1", " ", T1), (e) => code(e) === "REASON_REQUIRED");

  const { superseded, next } = amendReferral(record, { clinicalIndication: "updated indication" }, att, "dr-1", "corrected indication", T1);
  assert.equal(superseded.status.state, "SUPERSEDED"); assert.equal(next.record.document.version, 2);
  assert.equal(verifyReference(superseded, secureReference, att, T1).internal, "REVOKED_REFERENCE");
  assert.equal(verifyReference(next.record, next.secureReference, att, T1).public.valid, true);
  assert.notEqual(next.secureReference, secureReference);
  assert.ok(superseded.audit.some((a) => a.action === "SUPERSEDED"), "history preserved");
});

test("multi-examination referral: partial then full fulfilment, idempotent, no double fulfilment", () => {
  const { record, secureReference } = issueReferral(doc(), att, "dr-1", T0);
  let r = claimReferral(record, secureReference, att, { organizationId: "rad", actor: "r" }, true, T1).record;
  r = recordFulfilment(r, "i1", "exam-1", "r", T1);
  assert.equal(r.status.state, "PARTIALLY_FULFILLED"); assert.deepEqual(disclose(r).remainingItemIds, ["i2"]);
  assert.equal(recordFulfilment(r, "i1", "exam-1", "r", T1), r, "same (item, exam) is a no-op");
  assert.throws(() => recordFulfilment(r, "i1", "exam-2", "r", T1), (e) => code(e) === "ITEM_ALREADY_FULFILLED");
  assert.throws(() => recordFulfilment(r, "nope", "e", "r", T1), (e) => code(e) === "UNKNOWN_ITEM");
  assert.throws(() => amendReferral(r, {}, att, "dr", "x", T1), (e) => code(e) === "ALREADY_FULFILLING");
  r = recordFulfilment(r, "i2", "exam-2", "r", T1);
  assert.equal(r.status.state, "FULFILLED");
});

test("paper and external referrals are never presented as verified", () => {
  const p = receiveExternalPaperReferral(doc({ source: "EXTERNAL_PAPER", referrer: null, referralId: "paper-1" }), "recep", T0);
  assert.equal(p.trust, "UNVERIFIED_EXTERNAL"); assert.equal(p.contentHash, null);
  assert.equal(verifyReference(p, "anything", att, T1).internal, "UNKNOWN_REFERENCE");
  const ok = receiveExternalPaperReferral(doc({ source: "EXTERNAL_PAPER", referrer: null, referralId: "paper-2" }), "recep", T0);
  assert.throws(() => confirmExternalManually(ok, "recep", " ", T1), (e) => code(e) === "METHOD_REQUIRED");
  const m = confirmExternalManually(ok, "recep", "phoned referring clinic", T1);
  assert.equal(m.trust, "MANUALLY_CONFIRMED"); assert.notEqual(m.trust, "DIGITAL_ATTESTED");
  assert.throws(() => issueReferral(doc({ source: "EXTERNAL_PAPER" }), att, "u", T0), DomainError);
});

test("expiry sweep revokes the reference", () => {
  const { record, secureReference } = issueReferral(doc(), att, "dr-1", T0);
  assert.equal(expireIfDue(record, T1), record);
  const e = expireIfDue(record, "2027-03-01T00:00:00.000Z");
  assert.equal(e.status.state, "EXPIRED"); assert.equal(verifyReference(e, secureReference, att, T1).public.valid, false);
});

// ---------- modalities and screening ----------
test("modality catalogue covers the 14 modalities; self-booking is off by default; offering needs equipment, staff and licence", () => {
  assert.equal(Object.keys(MODALITIES).length, 14);
  assert.ok(Object.values(MODALITIES).every((m) => m.selfBookingAllowedByDefault === false));
  assert.equal(selfBookingAllowed("CT", undefined), false); assert.equal(selfBookingAllowed("US", ["US"]), true); assert.equal(selfBookingAllowed("CT", ["US"]), false);
  const o = modalityOffering({ modality: "CT", equipmentIds: [], licenceRecorded: false, qualifiedStaffIds: [], integrationValidation: "SIMULATED" });
  assert.deepEqual(o.blockers.sort(), ["LICENCE_NOT_RECORDED", "NO_EQUIPMENT", "NO_QUALIFIED_STAFF"]);
  const ok = modalityOffering({ modality: "US", equipmentIds: ["e"], licenceRecorded: false, qualifiedStaffIds: ["s"], integrationValidation: "SIMULATED" });
  assert.equal(ok.offerable, true); assert.equal(ok.claimableAsIntegrated, false);
  assert.equal(modalityOffering({ modality: "US", equipmentIds: ["e"], licenceRecorded: true, qualifiedStaffIds: ["s"], integrationValidation: "HARDWARE_VALIDATED" }).claimableAsIntegrated, true);
});

test("screening: software flags but never clears; unreviewed rules are inactive; humans decide", () => {
  const rules = [
    { id: "r1", modalities: ["MRI" as const], questionKey: "implant_mri_safety", triggerAnswer: "UNKNOWN_OR_YES" as const, severity: "BLOCK_UNTIL_PHYSICIAN" as const, clinicallyReviewedBy: "cmo-1" },
    { id: "r2", modalities: "ALL" as const, questionKey: "pregnancy", triggerAnswer: "UNKNOWN_OR_YES" as const, severity: "REVIEW" as const, clinicallyReviewedBy: null },
  ];
  const ev = evaluateScreening("MRI", { implant_mri_safety: "NO", pregnancy: "NO" }, rules);
  assert.equal(ev.autoCleared, false); assert.equal(ev.requiresClinicianDecision, true);
  assert.deepEqual(ev.flags, []);
  assert.ok(ev.unreviewedCoverageGaps.includes("pregnancy"), "unreviewed rule leaves a manual-screening gap");
  assert.equal(ev.requiresPhysician, true);
  const yes = evaluateScreening("MRI", { implant_mri_safety: "YES", pregnancy: "NO" }, rules);
  assert.equal(yes.flags[0]?.ruleId, "r1");
  const radiographer = { userId: "t", role: "RADIOGRAPHER" as const, credentialVerified: true };
  assert.throws(() => recordScreeningDecision(yes, radiographer, "CLEARED", "ok", T0), (e) => code(e) === "PHYSICIAN_REQUIRED");
  const rad = { userId: "dr", role: "RADIOLOGIST" as const, credentialVerified: true };
  assert.throws(() => recordScreeningDecision(yes, { ...rad, credentialVerified: false }, "CLEARED", "ok", T0), (e) => code(e) === "CREDENTIAL_NOT_VERIFIED");
  assert.throws(() => recordScreeningDecision(yes, { userId: "s", role: "SYSTEM", credentialVerified: true }, "CLEARED", "auto", T0), (e) => code(e) === "NOT_A_CLINICIAN");
  assert.throws(() => recordScreeningDecision(yes, rad, "CLEARED", "", T0), (e) => code(e) === "REASON_REQUIRED");
  const d = recordScreeningDecision(yes, rad, "CLEARED_WITH_CONDITIONS", "MRI-conditional implant, 1.5T only", T0, ["lab-egfr-1"]);
  assert.equal(d.by, "dr"); assert.deepEqual(d.labResultRefs, ["lab-egfr-1"]);
});

// ---------- scheduling ----------
const eq = (o: Partial<Equipment> = {}): Equipment => ({ id: "ct1", branchId: "b1", modalities: ["CT"], status: "IN_SERVICE", maintenanceWindows: [], requiredQualification: "CT_OPERATOR", turnaroundMinutes: 10, ...o });
const W = (s: string, e: string) => ({ start: `2027-01-11T${s}:00.000Z`, end: `2027-01-11T${e}:00.000Z` });

test("slot checks: status, modality, maintenance, qualification, branch, conflicts with turnaround buffer", () => {
  assert.deepEqual(checkSlot(eq(), "CT", W("09:00", "09:30"), [], ["CT_OPERATOR"], "b1"), []);
  for (const s of ["OUT_OF_SERVICE", "MAINTENANCE", "QUARANTINED", "DECOMMISSIONED"] as const)
    assert.deepEqual(checkSlot(eq({ status: s }), "CT", W("09:00", "09:30"), [], ["CT_OPERATOR"], "b1"), ["EQUIPMENT_NOT_IN_SERVICE"]);
  assert.deepEqual(checkSlot(eq(), "MRI", W("09:00", "09:30"), [], ["CT_OPERATOR"], "b1"), ["MODALITY_NOT_SUPPORTED"]);
  assert.deepEqual(checkSlot(eq({ maintenanceWindows: [W("09:15", "10:00")] }), "CT", W("09:00", "09:30"), [], ["CT_OPERATOR"], "b1"), ["MAINTENANCE_WINDOW"]);
  assert.deepEqual(checkSlot(eq(), "CT", W("09:00", "09:30"), [], [], "b1"), ["STAFF_NOT_QUALIFIED"]);
  assert.deepEqual(checkSlot(eq(), "CT", W("09:00", "09:30"), [], ["CT_OPERATOR"], "b2"), ["WRONG_BRANCH"]);
  assert.deepEqual(checkSlot(eq(), "CT", W("10:00", "09:00"), [], [], "b1"), ["INVALID_WINDOW"]);
  const existing = [{ id: "x", equipmentId: "ct1", ...W("09:00", "09:30"), active: true }];
  assert.deepEqual(checkSlot(eq(), "CT", W("09:35", "10:00"), existing, ["CT_OPERATOR"], "b1"), ["BOOKING_CONFLICT"], "inside the 10 minute turnaround");
  assert.deepEqual(checkSlot(eq(), "CT", W("09:45", "10:15"), existing, ["CT_OPERATOR"], "b1"), []);
  assert.deepEqual(checkSlot(eq(), "CT", W("09:00", "09:30"), existing.map((e) => ({ ...e, active: false })), ["CT_OPERATOR"], "b1"), []);
});

test("slot ledger: double booking prevented, idempotent on booking id, release frees, breakdown lists affected bookings", () => {
  const l = new SlotLedger(); const e = eq();
  const a = l.reserve(e, "CT", W("09:00", "09:30"), "bk1", ["CT_OPERATOR"], "b1");
  assert.equal(l.reserve(e, "CT", W("09:00", "09:30"), "bk1", ["CT_OPERATOR"], "b1"), a, "idempotent");
  assert.throws(() => l.reserve(e, "CT", W("09:10", "09:40"), "bk2", ["CT_OPERATOR"], "b1"), (x) => code(x) === "SLOT_UNAVAILABLE");
  assert.deepEqual(l.breakdown("ct1", "2027-01-11T08:00:00.000Z"), ["bk1"]);
  l.release("bk1");
  assert.ok(l.reserve(e, "CT", W("09:10", "09:40"), "bk2", ["CT_OPERATOR"], "b1"));
  assert.deepEqual(l.breakdown("ct1", "2027-01-11T08:00:00.000Z"), ["bk2"]);
});

// ---------- reporting ----------
const radiologist: Signer = { userId: "rad-1", role: "RADIOLOGIST", credentialStatus: "VERIFIED", licenceExpiresAt: "2028-01-01T00:00:00.000Z", automated: false };
const content: ReportContent = { language: "en", technique: "synthetic", findings: "no acute abnormality (synthetic)", impression: "normal (synthetic)" };

test("report: sign needs a verified human radiologist, then content is immutable and sealed", () => {
  let r = createReport("rep-1", "rad-1", T0);
  assert.throws(() => signReport(r, radiologist, T1), (e) => code(e) === "EMPTY_REPORT");
  r = saveDraft(r, content); r = saveDraft(r, { ...content, impression: "normal, revised (synthetic)" });
  assert.equal(r.draftSaves, 2);
  for (const bad of [{ ...radiologist, automated: true }, { ...radiologist, role: "AI" as const }, { ...radiologist, role: "SYSTEM" as const }]) assert.throws(() => signReport(r, bad, T1), (e) => code(e) === "AUTOMATED_SIGNING_FORBIDDEN");
  assert.throws(() => signReport(r, { ...radiologist, role: "RADIOGRAPHER" }, T1), (e) => code(e) === "SIGNER_ROLE");
  assert.throws(() => signReport(r, { ...radiologist, credentialStatus: "EXPIRED" }, T1), (e) => code(e) === "CREDENTIAL_NOT_VERIFIED");
  assert.throws(() => signReport(r, { ...radiologist, licenceExpiresAt: T0 }, T1), (e) => code(e) === "LICENCE_EXPIRED");
  const s = signReport(r, radiologist, T1);
  assert.equal(s.state.state, "SIGNED"); assert.ok(verifySeal(s));
  assert.equal(signReport(s, radiologist, T1), s, "idempotent");
  assert.throws(() => saveDraft(s, content), (e) => code(e) === "SIGNED_IMMUTABLE");
  assert.equal(verifySeal({ ...s, content: { ...s.content, impression: "tampered" } }), false);
  assert.throws(() => releaseReport({ ...s, content: { ...s.content, impression: "tampered" } }, "u", T1), (e) => code(e) === "SEAL_BROKEN");
  assert.equal(releaseReport(s, "u", T1).state.state, "RELEASED");
});

test("report: AI-assisted drafts need explicit human review; peer review policy enforced", () => {
  let r = saveDraft(createReport("rep-2", "rad-1", T0), content, { aiAssisted: true });
  assert.throws(() => signReport(r, radiologist, T1), (e) => code(e) === "AI_REVIEW_REQUIRED");
  r = confirmAiReviewed(r);
  assert.equal(signReport(r, radiologist, T1).state.state, "SIGNED");
  assert.throws(() => signReport(r, radiologist, T1, { peerReviewRequired: true }), (e) => code(e) === "PEER_REVIEW_REQUIRED");
  assert.equal(signReport(submitForReview(r, "rad-1", T0), radiologist, T1, { peerReviewRequired: true }).state.state, "SIGNED");
  assert.throws(() => saveDraft(r, content) && confirmAiReviewed(signReport(r, radiologist, T1)), (e) => code(e) === "NOT_EDITABLE");
});

test("report amendment creates a new version, preserves the original, supersedes only when the amendment is signed; addendum keeps the original", () => {
  const v1 = releaseReport(signReport(saveDraft(createReport("rep-3", "rad-1", T0), content), radiologist, T1), "u", T1);
  assert.throws(() => startRevision(v1, "AMENDMENT", "", "rad-1", T1), (e) => code(e) === "REASON_REQUIRED");
  assert.throws(() => startRevision(createReport("x", "a", T0), "AMENDMENT", "r", "a", T1), (e) => code(e) === "NOT_SIGNED");
  const { original, next } = startRevision(v1, "AMENDMENT", "laterality corrected", "rad-1", T1);
  assert.equal(original.state.state, "RELEASED", "original untouched while the amendment is a draft");
  assert.equal(next.versionNo, 2); assert.equal(next.supersedesVersionNo, 1); assert.equal(next.state.state, "DRAFT");
  const v2 = signReport(saveDraft(next, { ...content, findings: "corrected (synthetic)" }), radiologist, "2027-01-10T10:00:00.000Z");
  const v1after = applySignedRevision(original, v2, "rad-1", "2027-01-10T10:00:00.000Z");
  assert.equal(v1after.state.state, "SUPERSEDED"); assert.ok(verifySeal(v1after), "superseded original still verifies");
  const add = startRevision(v1, "ADDENDUM", "extra comment", "rad-1", T1).next;
  assert.equal(applySignedRevision(v1, signReport(saveDraft(add, content), radiologist, T1), "rad-1", T1).state.state, "RELEASED");
});

test("critical findings: need a non-push channel, an ack by the right person, escalation and a manual fallback", () => {
  const base = { id: "cf1", reportId: "rep-1", description: "synthetic critical finding", raisedBy: "rad-1", raisedAt: T0, responsibleClinicianId: "dr-ref", chain: [{ level: 0, recipientUserId: "dr-ref", ackWithinMinutes: 30 }, { level: 1, recipientUserId: "dir", ackWithinMinutes: 30 }] };
  assert.throws(() => raiseCriticalFinding({ ...base, channels: ["PUSH"] }), (e) => code(e) === "FALLBACK_CHANNEL_REQUIRED");
  assert.throws(() => raiseCriticalFinding({ ...base, channels: ["PUSH", "PHONE_CALL"], chain: [] }), (e) => code(e) === "ESCALATION_CHAIN_REQUIRED");
  assert.throws(() => raiseCriticalFinding({ ...base, channels: ["PHONE_CALL"], responsibleClinicianId: "" }), (e) => code(e) === "RESPONSIBLE_CLINICIAN_REQUIRED");
  const f = raiseCriticalFinding({ ...base, channels: ["PUSH", "PHONE_CALL"] });
  assert.equal(escalationDue(f, "2027-01-10T08:10:00.000Z").action, "NONE");
  assert.deepEqual(escalationDue(f, "2027-01-10T08:40:00.000Z"), { action: "ESCALATE", toLevel: 1, recipientUserId: "dir" });
  assert.equal(escalationDue({ ...f, escalatedToLevel: 1 }, "2027-01-10T08:40:00.000Z").action, "NONE");
  assert.equal(escalationDue(f, "2027-01-10T09:30:00.000Z").action, "MANUAL_FALLBACK_REQUIRED");
  assert.throws(() => acknowledgeCritical(f, "stranger", T1), (e) => code(e) === "NOT_AUTHORISED_TO_ACKNOWLEDGE");
  const a = acknowledgeCritical(f, "dir", T1);
  assert.equal(a.acknowledgedBy, "dir"); assert.equal(escalationDue(a, "2027-01-10T12:00:00.000Z").action, "NONE");
  assert.equal(acknowledgeCritical(a, "dr-ref", T1), a);
});

// ---------- cross-machine guards ----------
const ready = { referral: { state: "VERIFIED" as const, trust: "DIGITAL_ATTESTED" as const }, walkInAllowedForModality: false, booking: "CHECKED_IN" as const, exam: "SCHEDULED_ON_EQUIPMENT" as const, patientIdentityConfirmed: true, screeningDecision: "CLEARED" as const, equipmentBlockers: [] };

test("exam start guard: all conditions, unverified external refused, walk-in only where allowed, payment ignored", () => {
  assert.deepEqual(canStartExamination(ready), { allowed: true, blockers: [] });
  assert.deepEqual(canStartExamination({ ...ready, payment: "FAILED" }), { allowed: true, blockers: [] }, "failed payment never blocks clinical work");
  assert.ok(canStartExamination({ ...ready, referral: { state: "UNVERIFIED_EXTERNAL", trust: "UNVERIFIED_EXTERNAL" } }).blockers.includes("REFERRAL_NOT_ACTIVE"));
  assert.ok(canStartExamination({ ...ready, referral: { state: "MANUALLY_CONFIRMED", trust: "UNVERIFIED_EXTERNAL" } }).blockers.includes("REFERRAL_TRUST_NOT_ACCEPTED"));
  assert.equal(canStartExamination({ ...ready, referral: { state: "MANUALLY_CONFIRMED", trust: "MANUALLY_CONFIRMED" } }).allowed, true);
  assert.ok(canStartExamination({ ...ready, referral: null }).blockers.includes("REFERRAL_REQUIRED"));
  assert.equal(canStartExamination({ ...ready, referral: null, walkInAllowedForModality: true }).allowed, true);
  const g = canStartExamination({ ...ready, booking: "CONFIRMED", patientIdentityConfirmed: false, screeningDecision: null, equipmentBlockers: ["EQUIPMENT_NOT_IN_SERVICE"] });
  assert.deepEqual(g.blockers.sort(), ["EQUIPMENT:EQUIPMENT_NOT_IN_SERVICE", "PATIENT_IDENTITY_NOT_CONFIRMED", "PATIENT_NOT_CHECKED_IN", "SCREENING_NOT_CLEARED_BY_CLINICIAN"]);
  assert.ok(canStartExamination({ ...ready, screeningDecision: "NOT_CLEARED" }).blockers.includes("SCREENING_NOT_CLEARED_BY_CLINICIAN"));
});

test("release guard: signed and sealed; payment gate only by policy and never for critical findings", () => {
  const base = { report: "SIGNED" as const, payment: "UNPAID" as const, releaseRequiresPayment: false, criticalFinding: false, sealValid: true };
  assert.equal(canReleaseReport(base).allowed, true);
  assert.deepEqual(canReleaseReport({ ...base, report: "DRAFT" }).blockers, ["REPORT_NOT_SIGNED"]);
  assert.deepEqual(canReleaseReport({ ...base, sealValid: false }).blockers, ["SEAL_INVALID"]);
  assert.deepEqual(canReleaseReport({ ...base, releaseRequiresPayment: true }).blockers, ["PAYMENT_POLICY"]);
  assert.equal(canReleaseReport({ ...base, releaseRequiresPayment: true, payment: "PAID" }).allowed, true);
  assert.equal(canReleaseReport({ ...base, releaseRequiresPayment: true, criticalFinding: true }).allowed, true);
});

// ---------- events ----------
test("events: 15 contracts, required fields, no PHI keys, inbox dedupes", () => {
  assert.equal(Object.keys(RADIOLOGY_EVENTS).length, 15);
  const m = { eventId: "e1", occurredAt: T0, tenantId: "t1", idempotencyKey: "k1" };
  const ev = buildEvent("RadiologyReportSigned", { reportId: "r", versionNo: 1, organizationId: "o", contentHash: "h" }, m);
  assert.equal(ev.version, "1.0.0");
  assert.throws(() => buildEvent("RadiologyReportSigned", { reportId: "r" }, m), (e) => code(e) === "EVENT_FIELDS_MISSING");
  assert.throws(() => buildEvent("RadiologyReportSigned", { reportId: "r", versionNo: 1, organizationId: "o", contentHash: "h", findings: "text" }, m), (e) => code(e) === "PHI_IN_EVENT");
  assert.throws(() => buildEvent("RadiologyReferralCreated", { referralId: "r", organizationId: "o", source: "s", patientKey: "p", patientName: "n" }, m), (e) => code(e) === "PHI_IN_EVENT");
  const inbox = new Inbox(); assert.equal(inbox.accept(ev), true); assert.equal(inbox.accept(ev), false);
  // manifest event list and contract list agree (no drift)
  assert.deepEqual(radiologyManifest.events.map((e) => e.name).sort(), Object.keys(RADIOLOGY_EVENTS).sort());
});

// ---------- PACS ----------
test("PACS: ingest, duplicate, conflicting UID, corrupt bytes, failure then safe retry, reconcile", async () => {
  const pacs = new SimulatedPacs();
  const bytes = new TextEncoder().encode("synthetic-dicom-bytes");
  const sha = integrity(bytes);
  const acc = nextAccession("RAD1", 42, 2027);
  assert.equal(acc, "RAD1202700000042");
  const meta = { sopInstanceUid: "1.2.3.1", seriesInstanceUid: "1.2.3", studyInstanceUid: "1.2", accessionNumber: acc };
  pacs.registerStudyPatient("1.2", "pat-1");
  assert.deepEqual(await ingestInstance(pacs, bytes, meta, sha), { stored: true, duplicate: false });
  assert.deepEqual(await ingestInstance(pacs, bytes, meta, sha), { stored: false, duplicate: true });
  await assert.rejects(ingestInstance(pacs, new TextEncoder().encode("corrupted"), { ...meta, sopInstanceUid: "1.2.3.2" }, sha), (e) => code(e) === "INTEGRITY_FAILED");
  const other = new TextEncoder().encode("different"); 
  await assert.rejects(ingestInstance(pacs, other, meta, integrity(other)), (e) => code(e) === "INSTANCE_UID_CONFLICT");
  pacs.failNext = true;
  await assert.rejects(ingestInstance(pacs, bytes, { ...meta, sopInstanceUid: "1.2.3.3" }, sha), (e) => code(e) === "PACS_UNAVAILABLE");
  assert.deepEqual(await ingestInstance(pacs, bytes, { ...meta, sopInstanceUid: "1.2.3.3" }, sha), { stored: true, duplicate: false }, "retry after failure succeeds");
  const found = await pacs.findStudiesByAccession(acc);
  assert.equal(found[0]?.instanceCount, 2);
  assert.equal(reconcileStudy({ accessionNumber: acc, patientKey: "pat-1" }, found), "MATCHED");
  assert.equal(reconcileStudy({ accessionNumber: acc, patientKey: "pat-2" }, found), "PATIENT_MISMATCH");
  assert.equal(reconcileStudy({ accessionNumber: "OTHER", patientKey: "pat-1" }, found), "ACCESSION_UNKNOWN");
  assert.equal(reconcileStudy({ accessionNumber: acc, patientKey: "pat-1" }, []), "NO_STUDY");
  assert.equal(reconcileStudy({ accessionNumber: acc, patientKey: "pat-1" }, [...found, { ...found[0]!, studyInstanceUid: "9.9" }]), "DUPLICATE_STUDY");
  assert.throws(() => nextAccession("bad org", 1, 2027), (e) => code(e) === "ORG_CODE");
});

// ---------- vertical manifest + operating modes ----------
test("radiology manifest passes the framework conformance suite across all four operating modes", () => {
  const r = runConformance(radiologyManifest);
  assert.deepEqual(r.failures, []);
  assert.ok(r.checks > 40);
  // no manifest flag defaults on while the vertical is BUILD; the world-class features (contracts 1.56.0, founder defaults ON) are not launch-locked,
  // their ON default comes from the contracts catalogue (apps/api featureOn); every other flag stays launch-locked
  const WORLD_CLASS = new Set(["online_booking", "waitlist", "digital_forms", "insurance_claims", "followup_reminders", "feedback", "analytics", "inventory", "equipment", "credential_alerts", "data_requests", "referrer_portal", "self_checkin", "structured_reporting", "dose_tracking", "protocolling", "outside_import", "prep_instructions", "screening_programme"].map((k) => `radiology.${k}`));
  // GA (4 Dec 2026): a launch-locked flag (human, regulator or vendor gate) never defaults ON; the base product (master switch, queue, referral inbox,
  // tenant PACS) and the world-class modules default ON and are unlocked; screening-rule approval is the centre's own choice (unlocked, OFF)
  const BASE = new Set(["radiology.enabled", "radiology.queue", "radiology.inbound_inbox", "radiology.pacs.dicomweb"]);
  /** V6 founder enable (14 Dec 2026): reading proposals default ON; never auto-assigns. */
  const V6_ON = new Set(["radiology.reading_assignment"]);
  assert.equal(radiologyManifest.status, "GA");
  for (const f of radiologyManifest.featureFlags) {
    if (f.launchLocked) assert.equal(f.defaultOn, false, `${f.key}: gated, so OFF`);
    else if (BASE.has(f.key) || V6_ON.has(f.key) || WORLD_CLASS.has(f.key.replace(/^radiology\./, "")) || WORLD_CLASS.has(f.key)) assert.equal(f.defaultOn, true, `${f.key}: base or module, ON`);
    else assert.equal(f.key, "radiology.safety.rule_approval", `${f.key}: unexpected unlocked flag`);
  }
  assert.ok(radiologyManifest.integrations.every((i) => i.validationStatus === "NOT_VALIDATED"));
  assert.equal(new VerticalRegistry().register(radiologyManifest), undefined);
});

test("the four combinations run through one engine definition: Kiorly disconnected keeps every internal capability", () => {
  const m = radiologyManifest;
  const base = (structure: OperatingContext["structure"], kiorex: OperatingContext["kiorex"]): OperatingContext => ({
    structure, kiorex, country: "EG", grantedEntitlements: m.entitlements.map((e) => e.key), enabledFlags: m.featureFlags.map((f) => f.key),
    hostOrganizationVerticals: ["clinic"], marketplaceSwitches: { organization: true, branch: true, department: true, service: true }, kiorexReachable: kiorex === "CONNECTED",
  });
  const results = (["INDEPENDENT_ORGANIZATION", "INTEGRATED_DEPARTMENT"] as const).flatMap((s) => (["CONNECTED", "DISCONNECTED"] as const).map((k) => resolveOperatingMode(m, base(s, k))));
  assert.ok(results.every((r) => r.verticalAvailable && !r.hardKiorexDependency));
  assert.deepEqual(results.map((r) => r.marketplaceActive), [true, false, true, false]);
  const internal = results.map((r) => r.effectiveCapabilities.filter((c) => c !== "marketplace-publishing" && c !== "patient-results-access").length);
  assert.equal(new Set(internal).size, 1);
});

test("engine module registry and shared-engine ports are consistent and honest", () => {
  assert.equal(KRE_MODULES.length, 18);
  assert.equal(SHARED_ENGINE_PORTS.length, 14);
  assert.ok(SHARED_ENGINE_PORTS.every((p) => /^\d+\.\d+\.\d+$/.test(p.version)));
  assert.equal(SHARED_ENGINE_PORTS.find((p) => p.name === "InsuranceEngine")?.status, "NOT_BUILT_DEFINE_PORT");
  for (const mod of KRE_MODULES) if (mod.status === "IMPLEMENTED") assert.ok(mod.files.length > 0, `${mod.id} claims IMPLEMENTED with no files`);
});
