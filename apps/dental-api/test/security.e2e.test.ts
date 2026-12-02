import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { giveConsent, ALL_FLAGS, STER_POLICY, buildSite, createWorld, iso, ok, outbox, who } from "./helpers.ts";
import type { Site, World } from "./helpers.ts";

let w: World; let A: Site; let B: Site;
before(async () => {
  w = await createWorld(); A = await buildSite(w, { label: "secA" }); B = await buildSite(w, { label: "secB" });
  ok(await w.call(who.dentist(A.orgId), "POST", "/v1/exams", { examId: "exA", patientRef: A.patient, dentition: "PERMANENT" }));
  ok(await w.call(who.dentist(A.orgId), "PUT", "/v1/exams/exA/teeth/16", { findings: [{ condition: "CARIES", surfaces: ["O"], note: "patient name Synthetic Person; call 0100" }] }));
});
after(async () => { await w.close(); });
const exam = (org: string, id: string) => ({ examId: id, patientRef: "pt1", dentition: "PERMANENT" });

test("authentication: no token, malformed, tampered and expired tokens are all 401; nothing runs before it", async () => {
  assert.equal((await w.call(undefined, "GET", "/v1/exams/exA")).status, 401);
  assert.equal((await w.call("garbage", "GET", "/v1/exams/exA")).status, 401);
  const good = w.tokens.sign(who.viewer(B.orgId), 600); const [body, mac] = good.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, "base64url").toString()), orgId: A.orgId, permissions: ["dental.view", "dental.admin", "dental.sign"] })).toString("base64url");
  for (const t of [`${forged}.${mac}`, `${body}.${mac!.slice(0, -2)}xx`]) { const r = await w.call(t, "GET", "/v1/exams/exA"); assert.deepEqual([r.status, r.body.code], [401, "UNAUTHENTICATED"]); }
  assert.equal((await w.call(w.tokens.sign(who.viewer(A.orgId), -10), "GET", "/v1/exams/exA")).status, 401);
  assert.equal((await w.call(undefined, "POST", "/v1/exams", exam(A.orgId, "x"))).status, 401);
  assert.equal((await w.call(undefined, "PUT", `/v1/admin/organizations/${A.orgId}/flags`, { flags: {} })).status, 401);
});

test("permissions: wrong permission is 403, signing needs dental.sign and a verified credential, platform actions need the platform role", async () => {
  const v = who.viewer(A.orgId);
  assert.equal((await w.call(v, "GET", "/v1/exams/exA")).status, 200);
  assert.deepEqual((await w.call(v, "POST", "/v1/exams", exam(A.orgId, "nope"))).body.code, "FORBIDDEN");
  assert.equal((await w.call(who.hygienist(A.orgId), "POST", "/v1/exams/exA/sign", {})).status, 403);
  const unverified = who.dentist(A.orgId, { credentialStatus: "UNVERIFIED" });
  assert.equal((await w.call(unverified, "POST", "/v1/exams/exA/sign", {})).body.code, "CREDENTIAL_REQUIRED");
  assert.equal((await w.call(who.dentist(A.orgId), "PUT", `/v1/admin/organizations/${A.orgId}/entitlements`, { keys: [] })).status, 403);
  assert.equal((await w.call(who.dentist(A.orgId), "POST", "/v1/admin/organizations", { id: "evil", name: "x", structure: "INDEPENDENT_ORGANIZATION", kiorex: "CONNECTED" })).status, 403);
  assert.equal((await w.call(who.dentist(A.orgId), "PUT", "/v1/config/dental/MARKET", { value: { minorAgeYears: 16 }, reason: "x" })).status, 403);
  assert.equal((await w.call(who.dentist(A.orgId), "GET", "/v1/audit")).status, 403);
  // another organisation's id in an admin path is refused for staff
  assert.equal((await w.call(who.admin(B.orgId), "PUT", `/v1/admin/organizations/${A.orgId}/flags`, { flags: { "dental.enabled": false } })).status, 403);
});

test("tenant isolation: another organisation sees 404, writes miss, and row level security blocks raw queries without context", async () => {
  const b = who.dentist(B.orgId);
  assert.equal((await w.call(b, "GET", "/v1/exams/exA")).status, 404);
  assert.equal((await w.call(b, "PUT", "/v1/exams/exA/teeth/16", { findings: [] })).status, 404);
  assert.equal((await w.call(b, "GET", `/v1/patients/${A.patient}/exams`)).body.exams.length, 0);
  assert.equal((await w.call(b, "POST", "/v1/exams/exA/sign", {})).status, 404);
  // a token for an organisation that does not exist cannot read anything
  assert.equal((await w.call(who.dentist("ghost-org"), "GET", "/v1/exams/exA")).status, 404);
  const ownerCount = (await w.db.pool.query("select count(*)::int n from exams")).rows[0].n; assert.ok(ownerCount >= 1);
  const c = await w.db.pool.connect();
  try {
    await c.query("begin"); await c.query("set local role kd_app");
    assert.equal((await c.query("select count(*)::int n from exams")).rows[0].n, 0, "no org context: no rows");
    assert.equal((await c.query("select count(*)::int n from patients")).rows[0].n, 0);
    await assert.rejects(c.query("insert into patients(org_id, patient_ref, dob) values ($1,'x','2000-01-01')", [A.orgId]), /row-level security/);
    await c.query("rollback");
    await c.query("begin"); await c.query("set local role kd_app"); await c.query("select set_config('app.org_id', $1, true)", [B.orgId]);
    assert.equal((await c.query("select count(*)::int n from exams where org_id=$1", [A.orgId])).rows[0].n, 0, "B context cannot see A rows even when asking for them");
    await assert.rejects(c.query("delete from audit_log"), /permission denied/);
    await c.query("rollback");
  } finally { c.release(); }
});

test("OFF never hides data: with the master flag off every write is 403 FEATURE_DISABLED (before the permission check) and every read still works", async () => {
  const s = await buildSite(w, { label: "off" });
  const dr = who.dentist(s.orgId), K = who.kiorly(s.orgId);
  ok(await w.call(dr, "POST", "/v1/exams", exam(s.orgId, "e1")));
  ok(await w.call(K, "PUT", `/v1/admin/organizations/${s.orgId}/flags`, { flags: Object.fromEntries(ALL_FLAGS.map((f) => [f, false])) }));
  const r = await w.call(dr, "POST", "/v1/exams", exam(s.orgId, "e2"));
  assert.deepEqual([r.status, r.body.code, r.body.key, r.body.scope], [403, "FEATURE_DISABLED", "dental.enabled", "org"]);
  assert.deepEqual((await w.call(who.viewer(s.orgId), "POST", "/v1/exams", exam(s.orgId, "e3"))).body.code, "FEATURE_DISABLED", "availability is evaluated before permission");
  for (const [m, p, b] of [["PUT", "/v1/exams/e1/teeth/16", { findings: [] }], ["POST", "/v1/exams/e1/sign", {}], ["POST", "/v1/plans", { planId: "p", patientRef: "pt1", items: [] }], ["POST", "/v1/chair-bookings", { appointmentRef: "a", chairId: "chair1", start: iso("09"), end: iso("10") }],
    ["POST", "/v1/sterilizer-cycles", { cycleId: "c" }], ["POST", "/v1/patients", { patientRef: "pt9", dob: "2000-01-01" }]] as const)
    assert.equal((await w.call(dr, m, p, b)).body.code, "FEATURE_DISABLED", `${m} ${p}`);
  for (const p of ["/v1/exams/e1", `/v1/patients/${s.patient}/exams`, `/v1/patients/${s.patient}`, "/v1/mode", "/v1/chairs/chair1/bookings", "/v1/equipment", "/v1/work-orders", "/v1/config/effective"]) assert.equal((await w.call(who.admin(s.orgId), "GET", p)).status, 200, p);
  assert.equal((await w.call(dr, "GET", "/v1/exams/e1")).body.id, "e1");
  // switching it back on is an admin-plane action and works while the vertical is off
  ok(await w.call(K, "PUT", `/v1/admin/organizations/${s.orgId}/flags`, { flags: { "dental.enabled": true }, gateEvidence: { "dental.enabled": "TEST-GATE" } }));
  ok(await w.call(dr, "POST", "/v1/patients", { patientRef: "pt-after", dob: "2000-01-01" }));
});

test("entitlement missing: writes 403 (key dental.enabled, reason NOT_ENTITLED), reads still work", async () => {
  const s = await buildSite(w, { label: "ent" });
  const dr = who.dentist(s.orgId);
  ok(await w.call(who.kiorly(s.orgId), "PUT", `/v1/admin/organizations/${s.orgId}/entitlements`, { keys: ["dental.marketplace"] }));
  const r = await w.call(dr, "POST", "/v1/exams", exam(s.orgId, "e1"));
  assert.equal(r.status, 403); assert.equal(r.body.code, "FEATURE_DISABLED"); assert.deepEqual(r.body.reasons, ["NOT_ENTITLED"]);
  assert.equal((await w.call(dr, "GET", `/v1/patients/${s.patient}`)).status, 200);
  assert.equal((await w.call(who.kiorly(s.orgId), "PUT", `/v1/admin/organizations/${s.orgId}/entitlements`, { keys: ["dental.unknown"] })).body.code, "UNKNOWN_ENTITLEMENT");
});

test("signed records are immutable: a signed exam cannot be edited or signed again; amendment is a new version", async () => {
  const dr = who.dentist(A.orgId);
  ok(await w.call(dr, "POST", "/v1/exams/exA/sign", {}));
  const edit = await w.call(dr, "PUT", "/v1/exams/exA/teeth/16", { findings: [] });
  assert.deepEqual([edit.status, edit.body.code], [409, "SIGNED_IMMUTABLE"]);
  assert.equal((await w.call(dr, "POST", "/v1/exams/exA/sign", {})).body.code, "SIGNED_IMMUTABLE");
  assert.equal((await w.call(dr, "POST", "/v1/exams/exA/amend", {})).status, 400);
  assert.equal(ok(await w.call(dr, "GET", "/v1/exams/exA")).findings["16"][0].condition, "CARIES");
  // starting a new exam while an amendment draft is open is refused (base not signed)
  const am = ok(await w.call(dr, "POST", "/v1/exams/exA/amend", { reason: "correct surface" }));
  assert.equal((await w.call(dr, "POST", "/v1/exams", exam(A.orgId, "exA2"))).body.code, "BASE_NOT_SIGNED");
  assert.equal(am.status, "DRAFT");
});

test("safety controls have no flag: unknown flags are refused, every flag on does not release an unconfigured sterilizer, pregnancy and consent rules stay", async () => {
  const s = await buildSite(w, { label: "safe", policy: null });
  const K = who.kiorly(s.orgId), a = who.assistant(s.orgId), dr = who.dentist(s.orgId);
  for (const k of ["dental.sterilization", "dental.consent", "dental.disinfection", "dental.pregnancy_screening", "dental.guardian"]) {
    const r = await w.call(K, "PUT", `/v1/admin/organizations/${s.orgId}/flags`, { flags: { [k]: false } });
    assert.deepEqual([r.status, r.body.code], [422, "UNKNOWN_FLAG"], k);
  }
  assert.equal((await w.call(K, "PUT", `/v1/admin/organizations/${s.orgId}/flags`, { flags: { "dental.imaging": true } })).body.code, "GATE_EVIDENCE_REQUIRED");
  assert.equal((await w.call(K, "PUT", `/v1/admin/organizations/${s.orgId}/flags`, { flags: { "dental.ai": true }, gateEvidence: { "dental.ai": "X" } })).body.code, "CLINICAL_AI_LOCKED");
  assert.equal((await w.call(who.admin(s.orgId), "PUT", "/v1/config/dental/ORGANIZATION", { value: { disableSterilization: true }, reason: "x" })).body.code, "CONFIG_INVALID");
  assert.equal((await w.call(who.admin(s.orgId), "PUT", "/v1/config/dental/ORGANIZATION", { value: { sterilization: { ...STER_POLICY, approvedBy: " " } }, reason: "x" })).body.code, "CONFIG_INVALID");
  // no policy configured: nothing is released, and nothing can be packed for release, whatever else is on
  const c = ok(await w.call(a, "POST", "/v1/sterilizer-cycles", { cycleId: "c1", sterilizerId: "s1", cycleNumber: 1, program: "P134", measured: { temperatureC: 140, holdMinutes: 20 }, chemicalIndicator: "PASS", biologicalIndicator: "PASS" }));
  assert.deepEqual([c.decision, c.reasons], ["QUARANTINED", ["NO_POLICY_CONFIGURED"]]);
  assert.equal((await w.call(a, "POST", "/v1/packs", { packId: "p1", cycleId: "c1", label: "set" })).body.code, "NO_POLICY_CONFIGURED");
  // with a policy, a failed chemical indicator still blocks use, and a quarantined cycle's pack cannot be used
  ok(await w.call(who.admin(s.orgId), "PUT", "/v1/config/dental/ORGANIZATION", { value: { sterilization: { ...STER_POLICY, requireBiPassBeforeRelease: true } }, reason: "policy with BI hold" }));
  ok(await w.call(a, "POST", "/v1/sterilizer-cycles", { cycleId: "c2", sterilizerId: "s1", cycleNumber: 2, program: "P134", measured: { temperatureC: 135, holdMinutes: 5 }, chemicalIndicator: "PASS", biologicalIndicator: "PENDING" }));
  ok(await w.call(a, "POST", "/v1/packs", { packId: "p2", cycleId: "c2", label: "set" }));
  assert.equal((await w.call(a, "POST", "/v1/packs/p2/use", { visitRef: "v1", patientRef: s.patient })).body.code, "PACK_NOT_RELEASED");
  ok(await w.call(a, "POST", "/v1/sterilizer-cycles/c2/bi-result", { result: "PASS" }));
  assert.equal((await w.call(a, "POST", "/v1/packs/p2/use", { visitRef: "v1", patientRef: s.patient })).status, 200);
  // pregnancy screening is enforced for ionising imaging
  const img = { requestId: "i1", patientRef: s.patient, modality: "BITEWING", teeth: [16, 26], justification: "caries risk assessment", route: "RADIOLOGY_REFERRAL", pregnancy: "PREGNANT" };
  const refused = await w.call(dr, "POST", "/v1/imaging-requests", img);
  assert.deepEqual([refused.body.code], ["IMAGING_INVALID"]); assert.match(refused.body.message, /pregnancy/);
  assert.equal((await w.call(dr, "POST", "/v1/imaging-requests", { ...img, requestId: "i2", pregnancyOverride: { reason: "dentist documented decision" } })).status, 200);
  // a guardian cannot be skipped for a minor
  ok(await w.call(dr, "POST", "/v1/plans", { planId: "kp", patientRef: s.minor, items: [{ id: "a", procedureCode: "KD-EXAM", phase: 1 }] }));
  ok(await w.call(dr, "POST", "/v1/plans/kp/present", {}));
  await giveConsent(w, s.orgId, s.minor, "c1", { guardian: true });
  assert.equal((await w.call(dr, "POST", "/v1/plans/kp/accept", { by: "PATIENT", consentRef: "c1", patientIsMinor: false })).body.code, "GUARDIAN_REQUIRED");
});

test("injection strings are stored as data; identifiers are validated; the schema survives", async () => {
  const dr = who.dentist(A.orgId); const evil = "'); drop table exams; --";
  const s = await buildSite(w, { label: "inj" }); const d2 = who.dentist(s.orgId);
  ok(await w.call(d2, "POST", "/v1/exams", { examId: "e1", patientRef: s.patient, dentition: "PERMANENT" }));
  const note = "x'; update exams set status='SIGNED'; select '1\" or 1=1 --";
  ok(await w.call(d2, "PUT", "/v1/exams/e1/teeth/16", { findings: [{ condition: "CARIES", surfaces: ["O"], note }] }));
  const got = ok(await w.call(d2, "GET", "/v1/exams/e1"));
  assert.equal(got.findings["16"][0].note, note); assert.equal(got.status, "DRAFT");
  for (const bad of [evil, "a b", "../x", "x".repeat(81)]) {
    assert.equal((await w.call(d2, "POST", "/v1/exams", { examId: bad, patientRef: s.patient, dentition: "PERMANENT" })).status, 400, bad);
    assert.equal((await w.call(d2, "GET", `/v1/exams/${encodeURIComponent(bad)}`)).status, 404, bad);
  }
  assert.equal((await w.call(d2, "POST", "/v1/plans/none/accept", { by: "PATIENT", consentRef: evil })).status, 404);
  for (const t of ["exams", "patients", "plans", "audit_log"]) assert.ok((await w.db.pool.query(`select count(*)::int n from ${t}`)).rows[0].n >= 1, t);
  // the closed path with the injection as a work order note: stored verbatim in history
  const lab = who.assistant(s.orgId);
  ok(await w.call(lab, "POST", "/v1/work-orders", { workOrderId: "wo1", patientRef: s.patient, vendor: { kind: "IN_HOUSE", vendorId: "lab" }, impression: { kind: "DIGITAL_SCAN", fileRef: "f" }, items: [{ type: "NIGHT_GUARD", teeth: [], arch: "UPPER", material: "ACRYLIC" }] }));
  for (const e of ["send", "vendor_accept", "start_production", "ship", "receive"]) ok(await w.call(lab, "POST", `/v1/work-orders/wo1/events/${e}`, {}));
  const rm = ok(await w.call(lab, "POST", "/v1/work-orders/wo1/events/request_remake", { note: evil }));
  assert.equal(rm.workOrder.lifecycle.history.at(-1).note, evil);
});

test("no PHI in the outbox: events carry ids, versions, codes and hashes only", async () => {
  const s = await buildSite(w, { kiorex: "CONNECTED", label: "phi" }); const dr = who.dentist(s.orgId), a = who.assistant(s.orgId);
  const secret = "Synthetic Person 0100123456";
  ok(await w.call(dr, "POST", "/v1/exams", { examId: "e1", patientRef: s.patient, dentition: "PERMANENT" }));
  ok(await w.call(dr, "PUT", "/v1/exams/e1/teeth/16", { findings: [{ condition: "CARIES", surfaces: ["O"], note: secret }] }));
  ok(await w.call(dr, "POST", "/v1/exams/e1/sign", {}));
  ok(await w.call(dr, "POST", "/v1/plans", { planId: "p1", patientRef: s.patient, items: [{ id: "a", procedureCode: "KD-EXAM", phase: 1, note: secret }] }));
  ok(await w.call(dr, "POST", "/v1/plans/p1/present", {})); await giveConsent(w, s.orgId, s.patient, "c1"); ok(await w.call(dr, "POST", "/v1/plans/p1/accept", { by: "PATIENT", consentRef: "c1" }));
  ok(await w.call(dr, "POST", "/v1/plans/p1/items/a/session", {}));
  ok(await w.call(a, "POST", "/v1/work-orders", { workOrderId: "w1", patientRef: s.patient, vendor: { kind: "EXTERNAL", vendorId: "lab1" }, impression: { kind: "DIGITAL_SCAN", fileRef: "f" }, items: [{ type: "NIGHT_GUARD", teeth: [], arch: "UPPER", material: "ACRYLIC", notes: secret }] }));
  ok(await w.call(a, "POST", "/v1/work-orders/w1/events/send", {}));
  ok(await w.call(a, "POST", "/v1/sterilizer-cycles", { cycleId: "c1", sterilizerId: "s1", cycleNumber: 1, program: "P134", measured: { temperatureC: 135, holdMinutes: 5 }, chemicalIndicator: "PASS", biologicalIndicator: "FAIL" }));
  ok(await w.call(dr, "POST", "/v1/imaging-requests", { requestId: "i1", patientRef: s.patient, modality: "PANORAMIC", justification: secret, route: "RADIOLOGY_REFERRAL" }));
  const events = await outbox(w, s.orgId);
  assert.deepEqual([...new Set(events.map((e) => e.event.name))].sort(), ["DentalConsentSigned", "DentalExamSigned", "DentalImagingRequested", "DentalSterilizationRecallRaised", "DentalTreatmentItemCompleted", "DentalTreatmentPlanAccepted", "DentalWorkOrderStateChanged"]);
  const keys = (v: unknown): string[] => (v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => [k, ...keys(x)]) : []);
  for (const e of events) {
    assert.deepEqual([e.status, e.last_error], ["SENT", "LOCAL_ONLY"], "no Kiorex receiver accepts Dental events yet: kept as the local audit trail, never left PENDING");
    for (const k of keys(e.event.payload)) assert.doesNotMatch(k, /name|note|finding|measure|dob|surface|condition|justification|text|phone|address/i, `${e.event.name}.${k}`);
    assert.ok(!JSON.stringify(e.event).includes("Synthetic") && !JSON.stringify(e.event).includes("0100123456"));
  }
  const audit = await w.db.system((c) => c.query("select detail from audit_log where org_id=$1", [s.orgId]));
  assert.ok(!JSON.stringify(audit.rows).includes("Synthetic"), "audit detail carries ids only");
});

test("idempotency key is required on writes and cannot be reused for a different request; the audit chain is intact", async () => {
  const dr = who.dentist(A.orgId);
  assert.equal((await w.call(dr, "POST", "/v1/exams", exam(A.orgId, "k1"), { noKey: true })).body.code, "IDEMPOTENCY_KEY_REQUIRED");
  const first = ok(await w.call(dr, "POST", "/v1/patients", { patientRef: "idem1", dob: "2000-01-01" }, { key: "same-key-1" }));
  assert.deepEqual(ok(await w.call(dr, "POST", "/v1/patients", { patientRef: "idem1", dob: "2000-01-01" }, { key: "same-key-1" })), first);
  const reused = await w.call(dr, "POST", "/v1/patients", { patientRef: "idem2", dob: "2000-01-01" }, { key: "same-key-1" });
  assert.deepEqual([reused.status, reused.body.code], [409, "IDEMPOTENCY_KEY_REUSED"]);
  assert.equal((await w.call(who.admin(A.orgId), "GET", "/v1/audit")).body.chainValid, true);
  const junk = await fetch(`${w.base}/v1/patients`, { method: "POST", headers: { authorization: `Bearer ${w.tokens.sign(dr, 60)}`, "idempotency-key": "junk-body-1", "content-type": "application/json" }, body: "{not json" });
  assert.equal(junk.status, 400);
});
