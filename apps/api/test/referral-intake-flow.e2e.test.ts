// E18 referral consumer in the flow: a Clinic referral announced through the inbox becomes a bookable referral only with the patient's consent token,
// and a late cancellation, supersession or consent revocation stops work that has not started (races), without touching examinations already done.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildSite, createWorld, rejectsCode, slot, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import type { Principal } from "../src/auth.ts";

let w: World; let S: Site;
const SRC = "kiorex";
const svc = (org: string): Principal => ({ userId: "kiorex-platform", orgId: org, role: "SERVICE", permissions: ["radiology.inbox.deliver"], departmentIds: "*" });
const env = (type: string, ref: string, data: Record<string, unknown>) => ({ eventId: randomUUID(), type, aggregateType: type.startsWith("Patient") ? "PatientConsent" : "RadiologyReferral", aggregateId: ref, occurredAt: "2027-01-10T08:00:00.000Z", data });
const issued = (ref: string, v: number, patientRef = "pt-ext-1") => env("RadiologyReferralIssued", ref, { referralId: v === 1 ? ref : `${ref}:v${v}`, clinicId: "clinic-9", patientRef, version: v, modality: "CT", priority: "ROUTINE", issuedAt: "2027-01-10T08:00:00.000Z", validUntil: "2027-02-10T08:00:00.000Z", digestSha256: "b".repeat(64), trustLevel: "PLATFORM_ATTESTED", consentToken: `ct-${ref}-${v}` });
const cancelled = (ref: string, v: number) => env("RadiologyReferralCancelled", ref, { referralId: ref, clinicId: "clinic-9", patientRef: "pt-ext-1", version: v, reasonCode: "CLINICAL_CHANGE", cancelledAt: "2027-01-10T09:00:00.000Z" });
const superseded = (ref: string, v: number) => env("RadiologyReferralSuperseded", ref, { referralId: ref, supersededBy: `${ref}:v${v + 1}`, clinicId: "clinic-9", patientRef: "pt-ext-1", version: v, supersededByVersion: v + 1, reasonCode: "AMENDED", supersededAt: "2027-01-10T08:30:00.000Z" });
const revoked = (patientId: string, purposeCode: string) => env("PatientConsentRevoked", `con-${patientId}`, { patientId, consentId: `con-${randomUUID().slice(0, 6)}`, purposeCode, eventVersion: 1, tenantId: "t-1", correlationId: randomUUID() });
const deliver = (e: unknown) => w.app.deliverInbound(svc(S.orgId), { source: SRC, event: e });
const accept = (ref: string, consentToken: string, extra: Record<string, unknown> = {}) => w.app.acceptReferralIntake(who.reception(S.orgId), { source: SRC, referralId: ref, patientKey: S.patientKey, consentToken, procedureCode: "CT-HEAD", bodyRegion: "HEAD", ...extra });
const book = (refId: string, hh: string) => w.app.createBooking(who.reception(S.orgId), { serviceId: S.ctService, patientKey: S.patientKey, equipmentId: S.ct, ...slot(hh), referralId: refId, referralItemId: "i1" });
const intake = async (ref: string) => (await w.db.system((c) => c.query("select status, version from referral_intake where org_id=$1 and referral_id=$2", [S.orgId, ref]))).rows[0];

before(async () => {
  w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "rif" });
  await w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: ["radiology.enabled", "radiology.marketplace", "radiology.inbound_inbox"], gateEvidence: { "radiology.enabled": "G1", "radiology.marketplace": "G2", "radiology.inbound_inbox": "G3-test" } }, "inbox on for the test");
});
after(async () => { await w.close(); });

test("accepting an announced referral needs the patient's consent token; the local referral is MANUALLY_CONFIRMED (never upgraded to attested) and bookable", async () => {
  await deliver(issued("cr-1", 1));
  await rejectsCode(accept("cr-1", "wrong-token"), "REFERRAL_NOT_VALID");
  await rejectsCode(accept("cr-unknown", "ct-cr-unknown-1"), "REFERRAL_NOT_VALID");
  await rejectsCode(w.app.acceptReferralIntake(who.patient(S.orgId, S.patientKey), { source: SRC, referralId: "cr-1", patientKey: S.patientKey, consentToken: "ct-cr-1-1", procedureCode: "CT-HEAD", bodyRegion: "HEAD" }), "FORBIDDEN");
  const a = await accept("cr-1", "ct-cr-1-1");
  assert.equal(a.trust, "MANUALLY_CONFIRMED"); assert.equal(a.modality, "CT");
  assert.equal((await accept("cr-1", "ct-cr-1-1")).referralId, a.referralId, "accepting twice returns the same local referral (idempotent)");
  const bk = await book(a.referralId, "08"); assert.ok(bk.bookingId);
  const ev = (await w.db.system((c) => c.query("select event from outbox where org_id=$1 and event->>'name'='RadiologyReferralVerified' and event->'payload'->>'referralId'=$2", [S.orgId, a.referralId]))).rows;
  assert.equal(ev.length, 1);
});

test("race: a cancellation that arrives after booking stops the examination from starting and blocks new bookings; it does not delete the booking", async () => {
  await deliver(issued("cr-2", 1)); const a = await accept("cr-2", "ct-cr-2-1");
  const bk = await book(a.referralId, "09"); const recep = who.reception(S.orgId);
  await w.app.bookingEvent(recep, bk.bookingId, "confirm", `c:${bk.bookingId}`); await w.app.bookingEvent(recep, bk.bookingId, "check_in", `ci:${bk.bookingId}`);
  const ex = await w.app.createExam(recep, bk.bookingId);
  await deliver(cancelled("cr-2", 1)); assert.equal((await intake("cr-2")).status, "CANCELLED");
  await w.app.confirmIdentity(recep, ex.examId, `ok:${S.patientKey}`);
  await w.app.screen(who.radiologist(S.orgId), ex.examId, { pregnancy: "NO" }, { decision: "CLEARED", reason: "synthetic" });
  await w.app.scheduleOnEquipment(who.tech(S.orgId), ex.examId, S.ct);
  await rejectsCode(w.app.startExam(who.tech(S.orgId), ex.examId), "REFERRAL_WITHDRAWN");
  await rejectsCode(book(a.referralId, "10"), "REFERRAL_WITHDRAWN");
  await rejectsCode(accept("cr-2", "ct-cr-2-1"), "REFERRAL_WITHDRAWN");
  const affected = await w.app.listReferralIntake(recep, "CANCELLED"); assert.ok(affected.some((r: { referral_id: string; local_referral_id?: string }) => r.referral_id === "cr-2" && r.local_referral_id === a.referralId), "reception sees which local referral is affected");
});

test("race: a supersession blocks the old version; the new version is accepted with its own token", async () => {
  await deliver(issued("cr-3", 1)); const a1 = await accept("cr-3", "ct-cr-3-1");
  await deliver(superseded("cr-3", 1)); await rejectsCode(book(a1.referralId, "11"), "REFERRAL_WITHDRAWN");
  await deliver(issued("cr-3", 2)); assert.deepEqual([(await intake("cr-3")).status, (await intake("cr-3")).version], ["RECEIVED", 2]);
  await rejectsCode(accept("cr-3", "ct-cr-3-1"), "REFERRAL_NOT_VALID");
  const a2 = await accept("cr-3", "ct-cr-3-2"); assert.notEqual(a2.referralId, a1.referralId);
  assert.ok((await book(a2.referralId, "12")).bookingId);
  await rejectsCode(book(a1.referralId, "13"), "REFERRAL_WITHDRAWN");
});

test("consent revocation: announced referrals for that patient stop (CONSENT_REVOKED) and shares to others are revoked; a marketing revocation changes nothing", async () => {
  await deliver(issued("cr-4", 1, "pt-ext-9"));
  assert.equal((await deliver(revoked("pt-ext-9", "MARKETING"))).outcome, "APPLIED"); assert.equal((await intake("cr-4")).status, "RECEIVED");
  assert.equal((await deliver(revoked("pt-ext-9", "CARE_COORDINATION"))).outcome, "APPLIED"); assert.equal((await intake("cr-4")).status, "CONSENT_REVOKED");
  await rejectsCode(accept("cr-4", "ct-cr-4-1"), "REFERRAL_WITHDRAWN");
  await deliver(issued("cr-4", 1, "pt-ext-9")); assert.equal((await intake("cr-4")).status, "CONSENT_REVOKED", "a redelivered issue never revives a revoked consent");
  // a referrer portal link for a local referral of the same patient: the credential alone must not outlive the patient's consent
  await deliver(issued("cr-5", 1)); const accepted5 = await accept("cr-5", "ct-cr-5-1");
  const link = await w.app.issueReferrerPortalLink(who.reception(S.orgId), accepted5.referralId, { consentRef: "patient-consent-synthetic-rev", days: 30 });
  assert.equal((await w.app.openReferrerPortal(S.orgId, link.linkId, link.secret)).state, "ACCEPTED", "the link opens while the patient's consent stands");
  // a share of a released report for a patient linked to that Kiorly reference is revoked
  await w.db.system((c) => c.query("update patients set kiore\u0078_passport_ref='kxp_rev_1' where org_id=$1 and patient_key=$2", [S.orgId, S.patientKey]));
  await w.db.system(async (c) => {
    await c.query("insert into bookings(id,org_id,branch_id,department_id,service_id,modality,patient_key,state,state_version) values('bk-cr4',$1,$2,$3,$4,'CT',$5,'COMPLETED',0)", [S.orgId, S.branchId, S.deptId, S.ctService, S.patientKey]);
    await c.query("insert into exams(id,org_id,branch_id,department_id,booking_id,patient_key,modality,accession,state,state_version,applied_keys,history) values('ex-cr4',$1,$2,$3,'bk-cr4',$4,'CT','ACC-CR4','REPORTED',0,'[]','[]')", [S.orgId, S.branchId, S.deptId, S.patientKey]);
    await c.query("insert into reports(id,org_id,exam_id,assignee) values('rp-cr4',$1,'ex-cr4','rad-1')", [S.orgId]);
    for (const [id, aud] of [["sh-ref", "REFERRER"], ["sh-3p", "THIRD_PARTY"], ["sh-pt", "PATIENT"]]) await c.query("insert into report_shares(id,org_id,report_id,version_no,audience,token_hash,consent_basis,consent_by,expires_at,created_by) values($1,$2,'rp-cr4',1,$3,$4,'PATIENT_REQUEST','pt',now()+interval '1 day','recep-1')", [id, S.orgId, aud, randomUUID()]);
  });
  await deliver(revoked("kxp_rev_1", "DATA_SHARING"));
  const shares = (await w.db.system((c) => c.query("select id, revoked_at from report_shares where report_id='rp-cr4' order by id"))).rows as { id: string; revoked_at: Date | null }[];
  assert.deepEqual(shares.map((s) => [s.id, s.revoked_at !== null]), [["sh-3p", true], ["sh-pt", false], ["sh-ref", true]], "the patient's own access stays; shares to others end");
  // the referrer portal link for that patient's referral is revoked with the consent: it no longer opens and the audit says how many links ended
  const linkRow = (await w.db.system((c) => c.query("select revoked_at from referrer_links where org_id=$1 and link_id=$2", [S.orgId, link.linkId]))).rows[0] as { revoked_at: Date | null };
  assert.ok(linkRow.revoked_at !== null, "the referrer link is revoked in the store");
  await rejectsCode(w.app.openReferrerPortal(S.orgId, link.linkId, link.secret), "NOT_FOUND");
  const revDetail = (await w.db.system((c) => c.query("select detail from audit_log where org_id=$1 and action='CONSENT_REVOKED_APPLIED' order by id desc limit 1", [S.orgId]))).rows[0].detail as { referrerLinksRevoked?: number };
  assert.equal(revDetail.referrerLinksRevoked, 1, "the audit records how many referrer links were revoked");
  const aud = (await w.db.system((c) => c.query("select count(*)::int n from audit_log where org_id=$1 and action='CONSENT_REVOKED_APPLIED'", [S.orgId]))).rows[0].n; assert.ok(aud >= 2, "every applied revocation is audited");
});

test("ADR-102: a Clinic merge moves announced referrals to the survivor, so the survivor's later consent revocation stops them; a grant never revives; a self-merge is dead-lettered", async () => {
  await deliver(issued("cr-m1", 1, "pt-merged-1"));
  const m = env("PatientIdentityMerged", "merge-1", { survivorPatientId: "pt-survivor-1", mergedPatientId: "pt-merged-1", mergeId: "merge-1", eventVersion: 1, tenantId: "t", correlationId: randomUUID() });
  assert.equal((await deliver(m)).outcome, "APPLIED"); assert.equal((await deliver(m)).outcome, "DUPLICATE_IGNORED");
  const row = (await w.db.system((c) => c.query("select patient_ref, status from referral_intake where org_id=$1 and referral_id='cr-m1'", [S.orgId]))).rows[0]; assert.equal(row.patient_ref, "pt-survivor-1");
  await deliver(revoked("pt-survivor-1", "CARE_COORDINATION")); assert.equal((await intake("cr-m1")).status, "CONSENT_REVOKED");
  const g = env("PatientConsentGranted", "con-g", { patientId: "pt-survivor-1", consentId: "con-g1", purposeCode: "CARE_COORDINATION", scopeCode: "ALL", eventVersion: 1, tenantId: "t", correlationId: randomUUID() });
  assert.equal((await deliver(g)).outcome, "APPLIED"); assert.equal((await intake("cr-m1")).status, "CONSENT_REVOKED", "a grant never revives a stopped referral");
  const self = env("PatientIdentityMerged", "merge-x", { survivorPatientId: "p", mergedPatientId: "p", mergeId: "mx", eventVersion: 1, tenantId: "t", correlationId: randomUUID() });
  assert.equal((await deliver(self)).outcome, "DEAD_LETTERED");
});
