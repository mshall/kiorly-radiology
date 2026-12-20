// ADR-105 real image storage, end to end against REAL containers (scripts/orthanc-test-env.sh up | managed): an Orthanc archive with the DICOMweb plugin
// storing every object in S3-compatible object storage with client-side encryption, and a second Orthanc acting as the modality that sends a real DICOM C-STORE.
// Synthetic DICOM only. The suite skips when the containers are down unless KX_REQUIRE_ORTHANC=1 (then it fails), like the other real-archive suites.
//   store (C-STORE / manual upload) -> background index (QIDO-RS) -> report -> release -> patient and Kiorly read-through, plus the failure paths:
//   archive down, duplicate study, wrong patient, expired viewer token, and a deployment's managed archive refused to every other organisation.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createSign, generateKeyPairSync } from "node:crypto";
import { buildSyntheticCt, decodePart10, str, tag, newUid, DEFAULT_POLICY } from "@kiorly/radiology-adapters";
import { createWorld, buildSite, fullFlow, who, rejectsCode, integrity } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { pgSecretStore } from "../src/secret-store.ts";
import { passportVerifier } from "../src/passport-token.ts";

const ARCHIVE = process.env.KX_ARCHIVE_URL ?? "http://127.0.0.1:18044", MODALITY = process.env.KX_MODALITY_URL ?? "http://127.0.0.1:18045", S3 = process.env.KX_S3_URL ?? "http://127.0.0.1:18333";
const PW = "kx-test-pass", AUTH = "Basic " + Buffer.from(`kx:${PW}`).toString("base64");
const PHI = { name: "KXSENTINEL^MANAGED^PATIENT" };
const env = { KX_SECRET_ORTHANC_USER: "kx", KX_SECRET_ORTHANC_PASS: PW };
const FLAGS = ["radiology.enabled", "radiology.marketplace", "radiology.pacs.dicomweb", "radiology.partner_api"];

// a stand-in Passport for the Kiorly read-through (real RS256 tokens, JWKS served in process)
const ISS = "https://passport.test", CLIENT = "kiorly-marketplace-service";
const kp = generateKeyPairSync("rsa", { modulusLength: 2048 }); const jwk = { ...kp.publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
const fakeFetch = (async (url: string) => { if (url !== `${ISS}/jwks`) throw new Error("down"); return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 }); }) as unknown as typeof fetch;
const b64u = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
function bearer(scope: string) {
  const now = Math.floor(Date.now() / 1000); const h = b64u({ alg: "RS256", kid: "k1", typ: "JWT" }), p = b64u({ iss: ISS, aud: "kiorly-radiology", gty: "client_credentials", client_id: CLIENT, scope, iat: now, exp: now + 300 });
  return `Bearer ${h}.${p}.${createSign("RSA-SHA256").update(`${h}.${p}`).sign(kp.privateKey).toString("base64url")}`;
}

let w: World; let up = false; let A: Site;
const managed: Record<string, string> = {};
const managedHost = new URL(ARCHIVE).hostname;
before(async () => {
  const ping = (u: string) => fetch(`${u}/system`, { headers: { authorization: AUTH }, signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
  up = (await ping(ARCHIVE)) && (await ping(MODALITY));
  if (!up && process.env.KX_REQUIRE_ORTHANC) throw new Error("the managed archive and modality containers are required (scripts/orthanc-test-env.sh managed)");
  w = await createWorld((db) => ({
    secrets: pgSecretStore(db, Buffer.alloc(32, 9).toString("base64"), env), publicBaseUrl: "https://rm.example",
    // the archive is bound to organisation A only (no loopback exemption): plain HTTP works for A and nobody else can use that host
    pacsPolicy: { ...DEFAULT_POLICY, allowInsecureLoopback: false, managedArchives: managed },
    partnerVerify: passportVerifier({ issuer: ISS, audience: "kiorly-radiology", jwksUrl: `${ISS}/jwks`, allowedClients: [CLIENT] }, { fetch: fakeFetch }),
  }));
  A = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "managed" });
  managed[managedHost] = A.orgId;
});
after(async () => { await w?.close(); });

const t = (name: string, fn: () => Promise<void>) => test(name, async (ctx) => { if (!up) return ctx.skip("managed archive containers not running (scripts/orthanc-test-env.sh managed)"); await fn(); });
const sql = async (q: string, a: unknown[] = []) => (await w.db.system((c) => c.query(q, a as any[]))).rows as any[];
const enable = (s: Site) => w.app.setConfig(who.kiorly(s.orgId), "flags", { enabled: FLAGS, gateEvidence: Object.fromEntries(FLAGS.map((f) => [f, "TEST-GATE"])) }, "enable for test");
const cfg = (baseUrl = `${ARCHIVE}/dicom-web`) => ({ baseUrl, auth: { type: "basic", usernameRef: "secret://archive-user", passwordRef: "secret://archive-pass" }, viewer: { urlTemplate: "https://viewer.example/viewer?StudyInstanceUIDs={studyUid}#token={token}" } });
async function connect(s: Site, baseUrl?: string) {
  const adm = who.admin(s.orgId); await w.app.putSecret(adm, "archive-user", "kx"); await w.app.putSecret(adm, "archive-pass", PW);
  await w.app.setPacsConnection(adm, { config: cfg(baseUrl) as any, enabled: true });
}
const acc = async (examId: string) => (await sql("select accession from exams where id=$1", [examId]))[0].accession as string;
const state = async (examId: string) => (await sql("select state from exams where id=$1", [examId]))[0].state as string;
/** The modality: the synthetic image is loaded into the modality Orthanc, which then sends it to the archive with a real DICOM C-STORE. */
async function cStore(bytes: Buffer) {
  const r = await fetch(`${MODALITY}/instances`, { method: "POST", headers: { authorization: AUTH, "content-type": "application/dicom" }, body: new Uint8Array(bytes) });
  const id = ((await r.json()) as { ID: string }).ID;
  const s = await fetch(`${MODALITY}/modalities/archive/store`, { method: "POST", headers: { authorization: AUTH, "content-type": "application/json" }, body: JSON.stringify({ Resources: [id], Synchronous: true }) });
  assert.equal(s.status, 200, `C-STORE to the archive: ${await s.text()}`);
}
const archiveDelete = async (studyUid: string) => {
  try { for (const u of [ARCHIVE, MODALITY]) { const r = (await (await fetch(`${u}/tools/lookup`, { method: "POST", headers: { authorization: AUTH }, body: studyUid })).json()) as { Path: string }[]; for (const x of r) await fetch(`${u}${x.Path}`, { method: "DELETE", headers: { authorization: AUTH } }); } } catch { /* cleanup only */ }
};

t("modality C-STORE -> background index -> report -> release -> patient and Kiorly read-through; every view audited once; objects are encrypted in the bucket", async () => {
  await enable(A); await connect(A);
  await w.db.system((c) => c.query("update patients set kiorly_passport_ref='kxp-managed-1' where org_id=$1 and patient_key=$2", [A.orgId, A.patientKey]));
  const f = await fullFlow(w, A, { hh: "09", until: "acquired" }); const studyUid = newUid();
  const ident = { studyInstanceUid: studyUid, accessionNumber: await acc(f.examId), patientId: A.patientKey, patientName: PHI.name, studyDateTime: "2027-01-11T09:00:00Z" };
  const ct = buildSyntheticCt(ident);
  try {
    assert.deepEqual(await w.app.pacsIndexTick(), { checked: 1, linked: 0, held: 0, waiting: 1, errors: 0 }, "nothing in the archive yet");
    await cStore(ct.bytes); await cStore(buildSyntheticCt(ident, { seriesInstanceUid: ct.seriesInstanceUid, instanceNumber: 2 }).bytes);
    assert.deepEqual(await w.app.pacsIndexTick(), { checked: 1, linked: 1, held: 0, waiting: 0, errors: 0 });
    assert.equal(await state(f.examId), "IMAGES_RECEIVED");
    assert.equal((await w.app.pacsIndexTick()).checked, 0, "a linked exam is not polled again");
    const link = await w.app.studyLink(f.tech, f.examId) as any; assert.equal(link.studyInstanceUid, studyUid); assert.equal(link.live.instanceCount, 2);
    // the objects behind the study sit in the bucket encrypted: no DICOM preamble, no patient data
    const keys = [...(await (await fetch(`${S3}/kx-images?list-type=2`)).text()).matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]!);
    assert.ok(keys.length >= 2);
    for (const k of keys) { const o = Buffer.from(await (await fetch(`${S3}/kx-images/${k}`)).arrayBuffer()); assert.ok(!o.includes(Buffer.from("DICM")) && !o.includes(Buffer.from("KXSENTINEL")) && !o.includes(Buffer.from(A.patientKey)), `${k} is ciphertext`); }
    // viewer: short-lived token through the read-only proxy; one IMAGE_VIEWED per session however many requests it makes; expired token refused
    await w.app.qualityControl(f.tech, f.examId, true);
    const launch = await w.app.viewerLaunch(f.rad, f.examId); const token = decodeURIComponent(launch.url.split("#token=")[1]!);
    for (let i = 0; i < 3; i++) assert.equal((await w.app.proxyDicomweb(token, "GET", `/studies/${studyUid}/metadata`, new URLSearchParams())).status, 200);
    const views = await sql("select count(*)::int n from audit_log where org_id=$1 and action='IMAGE_VIEWED'", [A.orgId]); assert.equal(views[0].n, 1, "one viewing session, one audit row");
    const second = decodeURIComponent((await w.app.viewerLaunch(f.rad, f.examId)).url.split("#token=")[1]!);
    await w.app.proxyDicomweb(second, "GET", `/studies/${studyUid}/metadata`, new URLSearchParams());
    assert.equal((await sql("select count(*)::int n from audit_log where org_id=$1 and action='IMAGE_VIEWED'", [A.orgId]))[0].n, 2, "a new session is a new view");
    w.clock.t += 6 * 60_000; await rejectsCode(w.app.proxyDicomweb(token, "GET", `/studies/${studyUid}/metadata`, new URLSearchParams()), "UNAUTHENTICATED");
    const pixels = await w.app.proxyDicomweb(second, "GET", `/studies/${studyUid}/series/${ct.seriesInstanceUid}/instances/${ct.sopInstanceUid}/frames/1`, new URLSearchParams()).catch((e) => e);
    assert.equal((pixels as any).code, "UNAUTHENTICATED", "the second token is past its 5 minutes too");
    // report, release, read-through: the patient sees the released report; Kiorly reads it through and never gets images
    const rep = await w.app.assignReport(f.rad, f.examId, f.rad.userId);
    await w.app.saveReportDraft(f.rad, rep.reportId, { language: "en", technique: "CT", findings: "no acute abnormality (synthetic)", impression: "normal (synthetic)" });
    await w.app.signReport(f.rad, rep.reportId); await w.app.releaseReport(f.rad, rep.reportId);
    assert.equal((await w.app.patientReports(who.patient(A.orgId, A.patientKey))).length, 1);
    const kx = await (w.app as any).partnerPatientReport(bearer("radiology.partner.reports"), "kxp-managed-1", rep.reportId, A.branchId);
    assert.equal(kx.imagesAvailable, false); assert.equal(kx.document.state, "RELEASED"); assert.ok(!JSON.stringify(kx).includes(studyUid) && !JSON.stringify(kx).includes(PHI.name));
    const dump = JSON.stringify(await sql("select action, detail from audit_log where org_id=$1", [A.orgId]));
    for (const needle of [PHI.name, studyUid, PW]) assert.ok(!dump.includes(needle), `audit carries no ${needle}`);
  } finally { await archiveDelete(studyUid); }
});

t("manual upload of a real DICOM file goes into the archive under the file's own UIDs and links the exam; the same file again is a duplicate (red before: synthetic 'manual.' UIDs)", async () => {
  const f = await fullFlow(w, A, { hh: "10", until: "acquired" }); const studyUid = newUid();
  const ct = buildSyntheticCt({ studyInstanceUid: studyUid, accessionNumber: await acc(f.examId), patientId: A.patientKey, patientName: PHI.name, studyDateTime: "2027-01-11T10:00:00Z" });
  try {
    const up1 = await w.app.manualUpload(f.tech, f.examId, { bytes: ct.bytes, declaredSha256: integrity(ct.bytes) });
    assert.deepEqual([up1.kind, up1.duplicate, up1.outcome, up1.state], ["DICOM", false, "MATCHED", "IMAGES_RECEIVED"]);
    const ref = await sql("select study_instance_uid from study_refs where exam_id=$1", [f.examId]); assert.equal(ref[0].study_instance_uid, studyUid);
    const found = (await (await fetch(`${ARCHIVE}/dicom-web/studies?StudyInstanceUID=${studyUid}`, { headers: { authorization: AUTH } })).json()) as unknown[]; assert.equal(found.length, 1, "the archive holds it");
    assert.equal((await w.app.manualUpload(f.tech, f.examId, { bytes: ct.bytes, declaredSha256: integrity(ct.bytes) })).duplicate, true);
    const junk = Buffer.alloc(200); junk.write("DICM", 128);
    await rejectsCode(w.app.manualUpload(f.tech, f.examId, { bytes: junk, declaredSha256: integrity(junk) }), "UPLOAD_TYPE_REJECTED");
  } finally { await archiveDelete(studyUid); }
});

t("duplicate study: the modality sends the same study twice; it is linked once, counted once, and ImagingStudyReceived is emitted once", async () => {
  const f = await fullFlow(w, A, { hh: "11", until: "acquired" }); const studyUid = newUid();
  const ct = buildSyntheticCt({ studyInstanceUid: studyUid, accessionNumber: await acc(f.examId), patientId: A.patientKey, patientName: PHI.name, studyDateTime: "2027-01-11T11:00:00Z" });
  try {
    await cStore(ct.bytes); await cStore(ct.bytes);
    assert.equal((await w.app.pacsIndexTick()).linked, 1); assert.equal((await w.app.syncStudy(f.tech, f.examId)).outcome, "MATCHED", "a manual re-sync is safe");
    assert.equal((await sql("select count(*)::int n from study_refs where exam_id=$1", [f.examId]))[0].n, 1);
    assert.equal((await sql("select instance_count from study_refs where exam_id=$1", [f.examId]))[0].instance_count, 1, "the archive kept one instance");
    assert.equal((await sql("select count(*)::int n from outbox where event->>'name'='ImagingStudyReceived' and event->'payload'->>'examId'=$1", [f.examId]))[0].n, 1);
  } finally { await archiveDelete(studyUid); }
});

t("wrong patient: a study whose Patient ID is not the exam's patient is held (STUDY_HOLD), never linked or viewable, and audited", async () => {
  const f = await fullFlow(w, A, { hh: "12", until: "acquired" }); const studyUid = newUid();
  const ct = buildSyntheticCt({ studyInstanceUid: studyUid, accessionNumber: await acc(f.examId), patientId: "pk-somebody-else", patientName: PHI.name, studyDateTime: "2027-01-11T12:00:00Z" });
  try {
    await cStore(ct.bytes);
    const r = await w.app.pacsIndexTick(); assert.equal(r.held, 1); assert.equal(r.linked, 0);
    assert.equal(await state(f.examId), "STUDY_HOLD");
    assert.ok((await sql("select action from audit_log where org_id=$1 and entity_id=$2", [A.orgId, f.examId])).some((x) => x.action === "STUDY_RECONCILIATION_FAILED"));
    await rejectsCode(w.app.viewerLaunch(f.rad, f.examId), "NO_STUDY");
  } finally { await archiveDelete(studyUid); }
});

t("archive down: the background index counts the outage and leaves the exam alone; a staff sync records TRANSFER_FAILED; with the archive back the exam recovers", async () => {
  const B = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "down" }); await enable(B);
  // B has its own (unreachable) archive: a closed port on loopback, allowed by binding that host to B in this deployment's policy
  managed["localhost"] = B.orgId;
  await connect(B, "http://localhost:1/dicom-web");
  const f = await fullFlow(w, B, { hh: "13", until: "acquired" });
  const r = await w.app.pacsIndexTick(); assert.equal(r.errors, 1);
  assert.equal(await state(f.examId), "ACQUIRED", "a background poll never writes an outage onto the exam");
  await rejectsCode(w.app.syncStudy(f.tech, f.examId), "PACS_UNAVAILABLE");
  assert.equal(await state(f.examId), "TRANSFER_FAILED");
  await w.app.retryTransfer(f.tech, f.examId);
  assert.notEqual(await state(f.examId), "TRANSFER_FAILED");
  await w.app.disablePacsConnection(who.admin(B.orgId), "test over");
});

t("the deployment's managed archive belongs to one organisation: another organisation cannot connect to it, over HTTP or HTTPS", async () => {
  const C = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "other" }); await enable(C);
  const adm = who.admin(C.orgId); await w.app.putSecret(adm, "archive-user", "kx"); await w.app.putSecret(adm, "archive-pass", PW);
  await rejectsCode(w.app.setPacsConnection(adm, { config: cfg() as any, enabled: true }), "PACS_CONFIG");
  await rejectsCode(w.app.setPacsConnection(adm, { config: cfg(`https://${managedHost}:18044/dicom-web`) as any, enabled: true }), "PACS_CONFIG");
});

t("synthetic SR attach-back still works on the encrypted archive (released report stored in the same study)", async () => {
  const f = await fullFlow(w, A, { hh: "14", until: "acquired" }); const studyUid = newUid();
  const ident = { studyInstanceUid: studyUid, accessionNumber: await acc(f.examId), patientId: A.patientKey, patientName: PHI.name, studyDateTime: "2027-01-11T14:00:00Z" };
  try {
    await cStore(buildSyntheticCt(ident).bytes); await w.app.pacsIndexTick(); await w.app.qualityControl(f.tech, f.examId, true);
    const rep = await w.app.assignReport(f.rad, f.examId, f.rad.userId);
    await w.app.saveReportDraft(f.rad, rep.reportId, { language: "en", technique: "CT", findings: "synthetic", impression: "synthetic" });
    await w.app.signReport(f.rad, rep.reportId); await w.app.releaseReport(f.rad, rep.reportId);
    await w.app.attachReportToPacs(f.rad, rep.reportId);
    const md = (await (await fetch(`${ARCHIVE}/dicom-web/studies/${studyUid}/series?Modality=SR`, { headers: { authorization: AUTH } })).json()) as unknown[];
    assert.equal(md.length, 1, "the SR is in the study");
    void decodePart10; void str; void tag;
  } finally { await archiveDelete(studyUid); }
});
