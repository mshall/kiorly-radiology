import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildSite, createWorld, fullFlow, rejectsCode, who, integrity, dicomLike } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { demographicsConflict, phoneDigitVariants, sameFullName, validateNationalIdOrThrow } from "../src/patient-identity.ts";

let w: World; let A: Site; let B: Site;
before(async () => { w = await createWorld(); A = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "pida" }); B = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "pidb" }); });
after(async () => { await w.close(); });

const audits = (orgId: string, action: string, entityId?: string) => w.db.system(async (c) => (await c.query("select entity_id, detail from audit_log where org_id=$1 and action=$2 and ($3::text is null or entity_id=$3)", [orgId, action, entityId ?? null])).rows);

test("shared household phone: different people get two records and SHARED_PHONE_NEW_RECORD is audited; the old dob+phone stop still needs a justification", async () => {
  const r = who.reception(A.orgId);
  const mother = await w.app.registerPatient(r, { fullName: "Fatma Hassan Ibrahim", dob: "1985-02-02", phone: "01055550001", sex: "F" });
  const child = await w.app.registerPatient(r, { fullName: "Youssef Karim Ibrahim", sex: "F" as const, dob: "2016-04-04", phone: "+20 105 555 0001" });
  assert.notEqual(child.patientKey, mother.patientKey); assert.equal(child.reused, false);
  const rows = await audits(A.orgId, "SHARED_PHONE_NEW_RECORD");
  assert.deepEqual(rows.map((x) => x.entity_id), [child.patientKey]);
  assert.ok(!JSON.stringify(rows[0].detail).includes("0105555"), "no phone in the audit detail");
  // same phone AND same dob but a different name: stop, never attach
  await rejectsCode(w.app.registerPatient(r, { fullName: "Nour Samy Fathy", sex: "F" as const, dob: "2016-04-04", phone: "01055550001" }), "DUPLICATE_SUSPECTED");
});

test("same person (phone, full name incl. Arabic variants, dob) requires confirmPatientKey before reuse; name alone, phone alone or a different dob never attach", async () => {
  const r = who.reception(A.orgId);
  const a = await w.app.registerPatient(r, { fullName: "أحمد حسن علي", sex: "F" as const, dob: "1980-01-01", phone: "01055550002" });
  await rejectsCode(w.app.registerPatient(r, { fullName: "احمد حسن علي", sex: "F" as const, dob: "1980-01-01", phone: "+201055550002" }), "PATIENT_MATCH_CONFIRMATION_REQUIRED");
  const b = await w.app.registerPatient(r, { fullName: "احمد حسن علي", sex: "F" as const, dob: "1980-01-01", phone: "+201055550002", confirmPatientKey: a.patientKey });
  assert.equal(b.patientKey, a.patientKey); assert.equal(b.reused, true); assert.equal(b.reusedBy, "PHONE_NAME_DOB");
  assert.notEqual((await w.app.registerPatient(r, { fullName: "أحمد حسن علي", sex: "F" as const, dob: "1980-01-01", phone: "01055550003" })).patientKey, a.patientKey, "same name other phone");
  assert.notEqual((await w.app.registerPatient(r, { fullName: "أحمد حسن علي", sex: "F" as const, dob: "2008-01-01", phone: "01055550002" })).patientKey, a.patientKey, "father and son: same name and phone, different dob");
  assert.notEqual((await w.app.registerPatient(r, { fullName: "Mona Sayed Fathy", sex: "F" as const, dob: "1980-01-01", phone: "01055550002" }).catch(() => ({ patientKey: "blocked" }))).patientKey, a.patientKey);
});

test("twins (same surname, phone and dob, different given names) are two records after an explicit, audited override", async () => {
  const r = who.reception(A.orgId); const base = { dob: "2015-06-06", phone: "01055550004", sex: "M" as const };
  const omar = await w.app.registerPatient(r, { ...base, fullName: "Omar Tarek Mansour" });
  await rejectsCode(w.app.registerPatient(r, { ...base, fullName: "Amr Tarek Mansour" }), "DUPLICATE_SUSPECTED");
  const amr = await w.app.registerPatient(r, { ...base, fullName: "Amr Tarek Mansour", confirmNotDuplicate: "twin brothers, ID cards checked (synthetic)" });
  assert.notEqual(amr.patientKey, omar.patientKey);
  await rejectsCode(w.app.registerPatient(r, { ...base, fullName: "Omar Tarek Mansour" }), "PATIENT_MATCH_CONFIRMATION_REQUIRED");
  assert.equal((await w.app.registerPatient(r, { ...base, fullName: "Omar Tarek Mansour", confirmPatientKey: omar.patientKey })).patientKey, omar.patientKey);
});

test("national id: validated (400 NATIONAL_ID_INVALID), stored only as a blind index + last 4, reused unless sex or dob conflict", async () => {
  const r = who.reception(A.orgId);
  for (const bad of ["12345", "2980101123456X", "99801011234567", "29813011234567", "29801010099567"]) await rejectsCode(w.app.registerPatient(r, { fullName: "Bad Nid", sex: "F" as const, dob: "1990-01-01", phone: "01055550005", nationalId: bad }), "NATIONAL_ID_INVALID");
  const a = await w.app.registerPatient(r, { fullName: "Salma Nid Holder", sex: "F" as const, dob: "1985-03-02", phone: "01055550006", nationalId: "٢٨٥٠٣٠٢٠١٠٠١٢٣" });
  const row = await w.db.system(async (c) => (await c.query("select national_id_hash, national_id_last4, sex from patients where patient_key=$1", [a.patientKey])).rows[0]);
  assert.match(row.national_id_hash, /^[0-9a-f]{64}$/); assert.equal(row.national_id_last4, "0123"); assert.equal(row.sex, "F");
  const again = await w.app.registerPatient(r, { fullName: "Salma N.", sex: "F" as const, dob: "1985-03-02", phone: "01099990000", nationalId: "28503020100123" });
  assert.equal(again.patientKey, a.patientKey); assert.equal(again.reusedBy, "NATIONAL_ID");
  const diffDob = await w.app.registerPatient(r, { fullName: "Salma Nid Holder", sex: "F" as const, dob: "1990-01-01", phone: "01099990001", nationalId: "28503020100123" });
  assert.notEqual(diffDob.patientKey, a.patientKey);
  // no key configured: refused, never silently dropped
  const noKey = (await import("../src/app.ts")).buildApp({ db: w.db, attestor: w.attestor, pacs: w.pacs as never, patients: w.patients, pay: w.pay, notify: w.notify, tokens: w.tokens, imageSecret: w.imageSecret, now: w.now });
  await rejectsCode(noKey.registerPatient(r, { fullName: "No Key", sex: "F" as const, dob: "1990-01-01", phone: "01055550007", nationalId: "28503020100123" }), "NATIONAL_ID_NOT_CONFIGURED");
});

test("externalPatientKey equality reuses (idempotent), a different dob under the same key is a conflict", async () => {
  const r = who.reception(A.orgId); const key = `ext_${randomUUID().slice(0, 8)}`;
  const a = await w.app.registerPatient(r, { fullName: "Ext Person One", sex: "F" as const, dob: "1975-05-05", phone: "01055550008", externalPatientKey: key });
  const b = await w.app.registerPatient(r, { fullName: "Whatever Else", sex: "F" as const, dob: "1975-05-05", phone: "01077770000", externalPatientKey: key });
  assert.equal(b.patientKey, a.patientKey); assert.equal(b.reusedBy, "EXTERNAL_ID");
  await rejectsCode(w.app.registerPatient(r, { fullName: "Ext Person One", sex: "F" as const, dob: "1976-05-05", phone: "01055550008", externalPatientKey: key }), "EXTERNAL_KEY_CONFLICT");
});

test("match endpoint: ranked, masked, organisation isolated, 400 on an invalid id, explicit insufficient info, permission enforced", async () => {
  const r = who.reception(A.orgId);
  const x = await w.app.registerPatient(r, { fullName: "Karim Adel Soliman", dob: "1995-01-01", phone: "01055550010", nationalId: "29501011234561", sex: "M" });
  await w.app.registerPatient(who.reception(B.orgId), { fullName: "Karim Adel Soliman", dob: "1995-01-01", phone: "01055550010", nationalId: "29501011234561", sex: "M" });
  const m = await w.app.matchPatients(r, { name: "Karim Adel Soliman", phone: "+201055550010", nationalId: "29501011234561" });
  assert.equal(m.outcome, "VERIFIED_EXISTING");
  assert.deepEqual(m.candidates.map((c) => c.patientKey), [x.patientKey]);
  const s = JSON.stringify(m);
  assert.ok(!s.includes("Karim") && !s.includes("055550010") && !s.includes("29501011234561"), "no raw identifiers in the response");
  assert.equal(m.candidates[0]!.masked.nationalId, "*".repeat(10) + "4561");
  const byPhone = await w.app.matchPatients(r, { name: "Karim Adel Soliman", phone: "01055550010" });
  assert.equal(byPhone.candidates[0]!.patientKey, x.patientKey); assert.notEqual(byPhone.outcome, "VERIFIED_EXISTING", "name + phone alone is never verified");
  const other = await w.app.matchPatients(who.reception(B.orgId), { name: "Karim Adel Soliman", phone: "01055550010", nationalId: "29501011234561" });
  assert.equal(other.candidates.length, 1); assert.notEqual(other.candidates[0]!.patientKey, x.patientKey, "organisation B never sees organisation A's patient");
  const household = await w.app.matchPatients(r, { name: "Laila Adel Soliman", phone: "01055550010" });
  assert.notEqual(household.outcome, "VERIFIED_EXISTING");
  await rejectsCode(w.app.matchPatients(r, { nationalId: "12" }), "NATIONAL_ID_INVALID");
  assert.equal((await w.app.matchPatients(r, { name: "Karim" })).outcome, "INSUFFICIENT_INFO");
  await rejectsCode(w.app.matchPatients(who.patient(A.orgId, "x"), { name: "Karim Adel", phone: "01055550010" }), "FORBIDDEN");
});

test("pure helpers", () => {
  assert.equal(sameFullName("Omar Tarek Mansour", "Amr Tarek Mansour"), false);
  assert.equal(sameFullName("Mohamed Ali Hassan", "Muhammad Ali Hasan"), true);
  assert.ok(phoneDigitVariants("+20 105 555 0001").includes("01055550001"));
  assert.equal(validateNationalIdOrThrow("28503020100123").sex, "F");
  assert.equal(demographicsConflict({ dob: "1990-01-01", sex: null }, { dob: "1991-01-01" }), true);
  assert.equal(demographicsConflict({ dob: "1990-01-01", sex: null }, { sex: "F" }), false);
});

test("a study can never be associated with a different patient: exam patient_key must equal the booking's; a study uid belongs to one exam", async () => {
  const S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "pidg" });
  const f1 = await fullFlow(w, S);
  // 1. the exam row carries the booking's patient
  const ex = await w.db.system(async (c) => (await c.query("select e.patient_key ek, b.patient_key bk from exams e join bookings b on b.id=e.booking_id where e.id=$1", [f1.examId])).rows[0]);
  assert.equal(ex.ek, ex.bk);
  // 2. the database refuses an exam for another patient, and a re-pointed exam or booking
  const other = await w.app.registerPatient(who.reception(S.orgId), { fullName: "Someone Else Entirely", sex: "F" as const, dob: "1970-07-07", phone: "01055550099" });
  await rejectsCode(w.db.system((c) => c.query("update exams set patient_key=$2 where id=$1", [f1.examId, other.patientKey])), "EXAM_PATIENT_MISMATCH");
  await rejectsCode(w.db.system((c) => c.query("update bookings set patient_key=$2 where id=$1", [f1.bookingId, other.patientKey])), "EXAM_PATIENT_MISMATCH");
  await rejectsCode(w.db.system((c) => c.query("insert into exams(id,org_id,branch_id,department_id,booking_id,patient_key,modality,accession,state,state_version) select 'x'||gen_random_uuid(), org_id, branch_id, department_id, id, $2, modality, 'ACC-BAD-1', 'SCHEDULED', 0 from bookings where id=$1", [f1.bookingId, other.patientKey])), "EXAM_PATIENT_MISMATCH");
  // 3. the study reference cannot be moved to another exam or accession
  await rejectsCode(w.db.system((c) => c.query("update study_refs set exam_id='someone-elses-exam' where exam_id=$1", [f1.examId])), "STUDY_ASSOCIATION_MISMATCH");
  await rejectsCode(w.db.system((c) => c.query("update study_refs set accession='ACC-OTHER' where exam_id=$1", [f1.examId])), "STUDY_ASSOCIATION_MISMATCH");
  // 4. a second exam of ANOTHER patient cannot claim the first exam's study uid, and the first exam's study reference is untouched
  const f2 = await fullFlow(w, { ...S, patientKey: other.patientKey }, { hh: "13" });
  const before = await w.db.system(async (c) => (await c.query("select exam_id, instance_count, reconciliation from study_refs where study_instance_uid=$1", [f1.studyUid])).rows);
  assert.equal(before.length, 1); assert.equal(before[0].exam_id, f1.examId);
  const b = dicomLike("ZZZZ");
  await rejectsCode(w.app.ingestStudy(f2.tech, f2.examId, { studyInstanceUid: f1.studyUid, seriesInstanceUid: `${f1.studyUid}.9`, instances: [{ sopInstanceUid: `${f1.studyUid}.9.1`, bytes: b, declaredSha256: integrity(b) }] }), "STUDY_ASSOCIATED_WITH_OTHER_EXAM");
  const after = await w.db.system(async (c) => (await c.query("select exam_id, instance_count, reconciliation from study_refs where study_instance_uid=$1", [f1.studyUid])).rows);
  assert.deepEqual(after, before);
  // a study_refs row written for an exam always carries that exam's accession
  await rejectsCode(w.db.system((c) => c.query("insert into study_refs(org_id,exam_id,study_instance_uid,accession) values($1,$2,'9.9.9','WRONG')", [S.orgId, f2.examId])), "STUDY_ASSOCIATION_MISMATCH");
});

test("HTTP: POST /v1/patients/identity/match answers, an invalid National ID is a 400, an unauthenticated call is 401", async () => {
  const { buildServer } = await import("../src/http.ts");
  const srv = buildServer(w.app, w.tokens);
  await new Promise<void>((r) => srv.listen(0, r));
  try {
    const base = `http://127.0.0.1:${(srv.address() as import("node:net").AddressInfo).port}`;
    const call = async (token: string | null, body: unknown) => { const res = await fetch(`${base}/v1/patients/identity/match`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }); return { status: res.status, body: (await res.json()) as any }; };
    const tok = w.tokens.sign(who.reception(A.orgId), 600);
    const ok = await call(tok, { name: "Karim Adel Soliman", phone: "01055550010" }); assert.equal(ok.status, 200); assert.ok(Array.isArray(ok.body.candidates));
    const bad = await call(tok, { nationalId: "12" }); assert.equal(bad.status, 400); assert.equal(bad.body.error, "NATIONAL_ID_INVALID");
    assert.equal((await call(null, { name: "x" })).status, 401);
  } finally { await new Promise((r) => srv.close(r)); }
});

test("registration policy: name, date of birth and sex are required, and a national ID supplies sex", async () => {
  const r = who.reception(A.orgId);
  const err = await rejectsCode(w.app.registerPatient(r, { fullName: "No Sex Stated", dob: "1990-01-01", phone: "01055559991" }), "PATIENT_INCOMPLETE");
  assert.deepEqual((err as unknown as { missing: string[] }).missing, ["sex"]);
  await rejectsCode(w.app.registerPatient(r, { fullName: "   ", dob: "1990-01-01", phone: "01055559992", sex: "M" }), "PATIENT_INCOMPLETE");
  await rejectsCode(w.app.registerPatient(r, { fullName: "Impossible Date", dob: "1990-02-30", phone: "01055559993", sex: "M" }), "PATIENT_INCOMPLETE");
  assert.ok((await w.app.registerPatient(r, { fullName: "Sex From Id", dob: "1990-01-01", phone: "01055559994", nationalId: "29001010100016" })).patientKey);
});

test("a phone number is not required, and the same name and date of birth is still caught", async () => {
  const r = who.reception(A.orgId);
  const first = await w.app.registerPatient(r, { fullName: "No Phone Person", dob: "1975-05-05", sex: "F" });
  assert.ok(first.patientKey);
  await rejectsCode(w.app.registerPatient(r, { fullName: "no phone person", dob: "1975-05-05", sex: "F" }), "DUPLICATE_SUSPECTED");
  await rejectsCode(w.app.registerPatient(r, { fullName: "No Phone Person", dob: "1975-05-05", sex: "F", phone: "01055559995" }), "DUPLICATE_SUSPECTED");
  assert.ok((await w.app.registerPatient(r, { fullName: "No Phone Person", dob: "1975-05-05", sex: "F", confirmNotDuplicate: "different person, ID checked (synthetic)" })).patientKey);
  assert.equal((await w.db.tenant(A.orgId, (c) => c.query("select count(*)::int n from patients where full_name ilike 'no phone person' and phone_hash is null"))).rows[0].n, 2);
});

test("a dependent needs a guardian; a travel document number is never stored", async () => {
  const r = who.reception(A.orgId);
  const child = { fullName: "Synthetic Child Ward", dob: "2020-03-03", sex: "F" as const };
  await rejectsCode(w.app.registerPatient(r, { ...child, registration: { mode: "E_AUTHORIZED_REPRESENTATIVE" } }), "REGISTRATION_INCOMPLETE");
  const done = await w.app.registerPatient(r, { fullName: "Synthetic Visitor Abroad", dob: "1975-07-07", sex: "M", registration: { mode: "F_INTERNATIONAL", travelDocument: { number: "Q9988776", issuingCountry: "it" } } });
  const row = await w.db.system(async (c) => (await c.query("select registration from patients where patient_key=$1", [done.patientKey])).rows[0]);
  assert.equal((row!.registration as { travelDocument: { numberLast4: string } }).travelDocument.numberLast4, "8776");
  assert.ok(!JSON.stringify(row).includes("Q9988776"));
});
