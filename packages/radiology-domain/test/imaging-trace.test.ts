import test from "node:test";
import assert from "node:assert/strict";
import {
  DomainError, resolveRadiologyScope, sameScope, traceSeries, traceRemoteReading, traceExternalReferral, classifyStudyArrival, detectCrossFacilityConflicts,
  decideViewerAvailability, retrieveArchived, receiveExternalPaperReferral, confirmExternalManually, recordFulfilment, SimulatedPacs, ingestInstance, integrity, reconcileStudy, nextAccession,
} from "../src/index.ts";
import type { ReferralDocument, RemoteEvent } from "../src/index.ts";

// G01 S09 tracing and the four failure scenarios. Synthetic identifiers only; no images, no patient data.
const code = (e: unknown) => (e instanceof DomainError ? e.code : "NOT_DOMAIN_ERROR");
const throwsCode = (fn: () => unknown) => { try { fn(); } catch (e) { return code(e); } return "NO_THROW"; };
const T0 = "2027-02-01T08:00:00.000Z";
const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString();

test("S09-R001 scope: a hospital department is bound to its host and department, a standalone centre has neither, scopes never mix", () => {
  const dept = resolveRadiologyScope({ organizationType: "INTEGRATED_DEPARTMENT", organizationId: "o1", hostOrganizationId: "hosp-1", departmentId: "radiology" });
  const alone = resolveRadiologyScope({ organizationType: "INDEPENDENT_ORGANIZATION", organizationId: "c1" });
  assert.deepEqual(dept, { mode: "DEPARTMENT", hostOrganizationId: "hosp-1", departmentId: "radiology" });
  assert.deepEqual(alone, { mode: "STANDALONE", organizationId: "c1" });
  assert.equal(throwsCode(() => resolveRadiologyScope({ organizationType: "INTEGRATED_DEPARTMENT", organizationId: "o1", departmentId: "radiology" })), "SCOPE_DEPARTMENT_INCOMPLETE");
  assert.equal(throwsCode(() => resolveRadiologyScope({ organizationType: "INDEPENDENT_ORGANIZATION", organizationId: "c1", departmentId: "radiology" })), "SCOPE_STANDALONE_HAS_HOST");
  assert.equal(throwsCode(() => resolveRadiologyScope({ organizationType: "CLINIC", organizationId: "c1" })), "SCOPE_UNKNOWN");
  assert.equal(sameScope(dept, { ...dept }), true);
  assert.equal(sameScope(dept, { ...dept, departmentId: "ultrasound" }), false);
  assert.equal(sameScope(dept, alone), false);
});

test("S09-R010 missing series: a gap holds the study and names the series; a complete study does not hold", () => {
  const exp = [{ seriesInstanceUid: "1.2.1", instanceCount: 30 }, { seriesInstanceUid: "1.2.2", instanceCount: 12 }];
  assert.equal(traceSeries(exp, [{ seriesInstanceUid: "1.2.1", instanceCount: 30 }, { seriesInstanceUid: "1.2.2", instanceCount: 12 }]).hold, false);
  const missing = traceSeries(exp, [{ seriesInstanceUid: "1.2.1", instanceCount: 30 }]);
  assert.deepEqual([missing.status, missing.missing, missing.hold], ["MISSING_SERIES", ["1.2.2"], true]);
  const short = traceSeries(exp, [{ seriesInstanceUid: "1.2.1", instanceCount: 29 }, { seriesInstanceUid: "1.2.2", instanceCount: 12 }, { seriesInstanceUid: "9.9", instanceCount: 1 }]);
  assert.deepEqual([short.status, short.short, short.extra, short.hold], ["SHORT_SERIES", [{ seriesInstanceUid: "1.2.1", expected: 30, found: 29 }], ["9.9"], true]);
});

test("S09-R010 against the simulated archive: images ingested for two of three expected series are traced as missing", async () => {
  const pacs = new SimulatedPacs(); const acc = nextAccession("RAD", 7, 2027);
  pacs.registerStudyPatient("1.2.3", "p1");
  for (const [n, series] of [[1, "1.2.3.1"], [2, "1.2.3.1"], [3, "1.2.3.2"]] as const) {
    const bytes = new TextEncoder().encode(`synthetic-${n}`);
    await ingestInstance(pacs, bytes, { sopInstanceUid: `1.2.3.${n}.9`, seriesInstanceUid: series, studyInstanceUid: "1.2.3", accessionNumber: acc }, integrity(bytes));
  }
  const [study] = await pacs.findStudiesByAccession(acc);
  assert.equal(study!.seriesCount, 2);
  const t = traceSeries([{ seriesInstanceUid: "1.2.3.1", instanceCount: 2 }, { seriesInstanceUid: "1.2.3.2", instanceCount: 1 }, { seriesInstanceUid: "1.2.3.3", instanceCount: 1 }], [{ seriesInstanceUid: "1.2.3.1", instanceCount: 2 }, { seriesInstanceUid: "1.2.3.2", instanceCount: 1 }]);
  assert.deepEqual(t.missing, ["1.2.3.3"]);
});

test("S09-R013 remote reading is traced in time order; a report without assignment, share or after revocation is a hold", () => {
  const ev = (type: RemoteEvent["type"], min: number): RemoteEvent => ({ type, at: at(min), actor: "u", readerOrganizationId: "reader-org" });
  const ok = traceRemoteReading([ev("REPORT_RETURNED", 30), ev("ASSIGNED", 0), ev("IMAGES_SHARED", 5)]);
  assert.deepEqual([ok.state, ok.hold, ok.gaps, ok.events.map((x) => x.type)], ["RETURNED", false, [], ["ASSIGNED", "IMAGES_SHARED", "REPORT_RETURNED"]]);
  assert.deepEqual(traceRemoteReading([ev("IMAGES_SHARED", 5), ev("REPORT_RETURNED", 30)]).gaps, ["REPORT_WITHOUT_ASSIGNMENT"]);
  assert.deepEqual(traceRemoteReading([ev("ASSIGNED", 0), ev("REPORT_RETURNED", 30)]).gaps, ["REPORT_WITHOUT_SHARE"]);
  const revoked = traceRemoteReading([ev("ASSIGNED", 0), ev("IMAGES_SHARED", 5), ev("SHARE_REVOKED", 10), ev("REPORT_RETURNED", 30)]);
  assert.deepEqual([revoked.gaps, revoked.hold], [["REPORT_AFTER_REVOCATION"], true]);
  assert.equal(traceRemoteReading([ev("ASSIGNED", 0), ev("IMAGES_SHARED", 5), ev("SHARE_REVOKED", 10)]).state, "REVOKED");
  assert.equal(traceRemoteReading([]).state, "NOT_ASSIGNED");
  assert.deepEqual(traceRemoteReading([ev("IMAGES_SHARED", 5)]).gaps, ["SHARED_WITHOUT_ASSIGNMENT"]);
});

const doc = (): ReferralDocument => ({
  referralId: "ref-ext-1", version: 1, patientKey: "pat-1", referrer: { practitionerId: "dr-x", organizationId: "org-other", credentialStatus: "UNVERIFIED" }, source: "EXTERNAL_PAPER",
  items: [{ itemId: "i1", modality: "XRAY", procedureCode: "XR-CHEST", bodyRegion: "CHEST", fulfilledByExamIds: [] }], clinicalIndication: "synthetic", priority: "ROUTINE", createdAt: T0, expiresAt: "2027-03-01T08:00:00.000Z",
} as ReferralDocument);

test("S09-R016 external referral trace: source and trust are explicit, manual confirmation is named, and unverified is never shown as verified", () => {
  const received = receiveExternalPaperReferral(doc(), "frontdesk-1", at(0));
  const t1 = traceExternalReferral(received);
  assert.deepEqual([t1.source, t1.trust, t1.presentedAsVerified, t1.manuallyConfirmedBy], ["EXTERNAL_PAPER", "UNVERIFIED_EXTERNAL", false, null]);
  const confirmed = confirmExternalManually(received, "tech-2", "phoned referrer", at(10));
  const fulfilled = recordFulfilment(confirmed, "i1", "exam-77", "tech-2", at(60));
  const t2 = traceExternalReferral(fulfilled);
  assert.deepEqual([t2.trust, t2.presentedAsVerified, t2.manuallyConfirmedBy, t2.fulfilledExamIds], ["MANUALLY_CONFIRMED", false, "tech-2", ["exam-77"]]);
  assert.deepEqual(t2.steps.map((s) => s.action), ["RECEIVED_UNVERIFIED_EXTERNAL", "MANUALLY_CONFIRMED", "FULFILLED_ITEM"]);
});

test("S09-R019 late studies: due, late, arrived, arrived late and conflicting are told apart; the window is required", () => {
  const found = [{ studyInstanceUid: "u1", accessionNumber: "A", patientKey: "p", modality: "XRAY", seriesCount: 1, instanceCount: 1 }];
  const base = { performedAt: at(0), windowMinutes: 30, found: [] as typeof found };
  assert.equal(classifyStudyArrival({ ...base, now: at(10) }), "NOT_DUE");
  assert.equal(classifyStudyArrival({ ...base, now: at(31) }), "LATE");
  assert.equal(classifyStudyArrival({ ...base, now: at(31), found, arrivedAt: at(20) }), "ARRIVED");
  assert.equal(classifyStudyArrival({ ...base, now: at(90), found, arrivedAt: at(45) }), "ARRIVED_LATE");
  assert.equal(classifyStudyArrival({ ...base, now: at(40), found: [...found, { ...found[0]!, studyInstanceUid: "u2" }] }), "CONFLICT");
  for (const w of [0, -5, 1.5, Number.NaN]) assert.equal(throwsCode(() => classifyStudyArrival({ ...base, now: at(1), windowMinutes: w })), "ARRIVAL_WINDOW");
});

test("S09-R020 duplicate identifiers across facilities are conflicts, never merged; within one facility reconcileStudy still holds a duplicate", () => {
  const rows = [
    { facilityId: "f1", accessionNumber: "ACC1", studyInstanceUid: "u-1", patientKey: "pk-1" },
    { facilityId: "f2", accessionNumber: "ACC1", studyInstanceUid: "u-2", patientKey: "pk-1" },
    { facilityId: "f1", accessionNumber: "ACC2", studyInstanceUid: "u-9", patientKey: "pk-2" },
    { facilityId: "f3", accessionNumber: "ACC3", studyInstanceUid: "u-9", patientKey: "pk-3" },
    { facilityId: "f1", accessionNumber: "ACC4", studyInstanceUid: "u-4", patientKey: "pk-4" },
  ];
  assert.deepEqual(detectCrossFacilityConflicts(rows), [
    { kind: "ACCESSION_IN_TWO_FACILITIES", identifier: "ACC1", facilities: ["f1", "f2"] },
    { kind: "STUDY_UID_IN_TWO_FACILITIES", identifier: "u-9", facilities: ["f1", "f3"] },
  ]);
  assert.deepEqual(detectCrossFacilityConflicts([rows[4]!]), []);
  assert.equal(nextAccession("AAA", 1, 2027) === nextAccession("BBB", 1, 2027), false, "org-scoped accessions do not collide by construction");
  const s = (uid: string) => ({ studyInstanceUid: uid, accessionNumber: "ACC1", patientKey: "pk-1", modality: "XRAY", seriesCount: 1, instanceCount: 1 });
  assert.equal(reconcileStudy({ accessionNumber: "ACC1", patientKey: "pk-1" }, [s("a"), s("b")]), "DUPLICATE_STUDY");
});

test("S09-R021 unavailable viewer: reading is blocked and a next step is shown, but no clinical state changes and the report stays reachable", () => {
  const up = decideViewerAvailability({ reachable: true });
  assert.deepEqual([up.viewer, up.readingBlocked, up.nextStep], ["AVAILABLE", false, "NONE"]);
  for (const reason of ["TIMEOUT", "NOT_FOUND", "FORBIDDEN", "SERVER_ERROR"] as const) {
    const d = decideViewerAvailability({ reachable: false, reason });
    assert.deepEqual([d.viewer, d.readingBlocked, d.clinicalStateChanged, d.reportAccessible, d.nextStep, d.reason], ["UNAVAILABLE", true, false, true, "RETRY_OR_USE_ALTERNATE_VIEWER", reason]);
  }
});

test("S09-R023 archived retrieval: charged once on success, nothing on failure, never lost, retryable, with the simulated PACS failing once", async () => {
  const pacs = new SimulatedPacs();
  const bytes = new TextEncoder().encode("synthetic-archived"); const acc = nextAccession("RAD", 9, 2027);
  pacs.registerStudyPatient("2.9", "p1");
  await ingestInstance(pacs, bytes, { sopInstanceUid: "2.9.1", seriesInstanceUid: "2.9.0", studyInstanceUid: "2.9", accessionNumber: acc }, integrity(bytes));
  const a = { studyId: "st-1", tier: "ARCHIVE" as const, bytes: 1_000 };
  pacs.failNext = true;
  const failed = await retrieveArchived(a, () => pacs.findStudiesByPatient("p1"));
  assert.deepEqual([failed.outcome, failed.chargedBytes, failed.tierAfter, failed.dataLost, failed.retryable], ["FAILED", 0, "ARCHIVE", false, true]);
  const ok = await retrieveArchived(a, () => pacs.findStudiesByPatient("p1"));
  assert.deepEqual([ok.outcome, ok.chargedBytes, ok.tierAfter, ok.retryable], ["OK", 1_000, "HOT", false]);
  assert.equal((await retrieveArchived({ ...a, tier: "HOT" }, async () => 1)).chargedBytes, 0, "a hot study is not an archive retrieval");
});
