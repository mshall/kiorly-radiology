import test from "node:test";
import assert from "node:assert/strict";
import { acceptAnnouncedReferral } from "../src/index.ts";

const T = "2027-01-10T08:00:00.000Z";
const doc = (source: string) => ({ referralId: "kx-1", version: 1, patientKey: "pk1", referrer: null, source: source as never, items: [{ itemId: "i1", modality: "CT", procedureCode: "CT-HEAD", bodyRegion: "HEAD", fulfilledByExamIds: [] }], clinicalIndication: "n/a", priority: "ROUTINE" as const, createdAt: T, expiresAt: "2027-02-01T00:00:00.000Z" });

test("an announced Clinic referral is MANUALLY_CONFIRMED with the method recorded, keeps its source, and is never DIGITAL_ATTESTED", () => {
  const r = acceptAnnouncedReferral(doc("KIORLY_CLINIC"), "recep", "CONTRACT_INTAKE_CONSENT_TOKEN", T);
  assert.equal(r.trust, "MANUALLY_CONFIRMED"); assert.equal(r.document.source, "KIORLY_CLINIC"); assert.equal(r.attestation, null);
  assert.equal(r.manualConfirmation?.method, "CONTRACT_INTAKE_CONSENT_TOKEN");
  assert.ok(r.audit.some((a) => a.action === "RECEIVED_ANNOUNCEMENT"));
});
test("paper and self-booking sources are refused on this path", () => {
  assert.throws(() => acceptAnnouncedReferral(doc("EXTERNAL_PAPER"), "recep", "x", T), /NOT_ANNOUNCED|only Clinic/);
  assert.throws(() => acceptAnnouncedReferral(doc("SELF_BOOKING"), "recep", "x", T), /only Clinic/);
});
