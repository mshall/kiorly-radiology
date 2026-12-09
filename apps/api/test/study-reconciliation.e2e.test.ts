// Study reconciliation: a held study can be checked again or set aside (never force-accepted), and images with no order are listed. Synthetic data, simulated archive.
import test, { before, after } from "node:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import assert from "node:assert/strict";
import { DEFAULT_POLICY } from "@kiorly/radiology-adapters";
import { pgSecretStore } from "../src/secret-store.ts";
import { buildSite, createWorld, dicomLike, fullFlow, integrity, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
// a stand-in archive answering the study search only (DICOM JSON)
const archive: { uid: string; acc: string }[] = [];
const qido = createServer((_q, res) => { res.setHeader("content-type", "application/dicom+json"); res.end(JSON.stringify(archive.map((s) => ({ "0020000D": { vr: "UI", Value: [s.uid] }, "00080050": { vr: "SH", Value: [s.acc] }, "00100020": { vr: "LO", Value: ["P-SYNTH"] } })))); });
const secretEnv = {};
before(async () => { await new Promise<void>((r) => qido.listen(0, "127.0.0.1", r)); w = await createWorld((db) => ({ secrets: pgSecretStore(db, Buffer.alloc(32, 5).toString("base64"), secretEnv), pacsPolicy: { ...DEFAULT_POLICY, allowInsecureLoopback: true } })); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "recon" }); });
after(async () => { await w.close(); qido.close(); });

const one = (uid: string, seed: string) => ({ studyInstanceUid: uid, seriesInstanceUid: `${uid}.1`, instances: [{ sopInstanceUid: `${uid}.1.1`, bytes: dicomLike(seed), declaredSha256: integrity(dicomLike(seed)) }] });
const state = async (id: string) => (await w.db.system(async (c) => (await c.query("select state from exams where id=$1", [id])).rows[0])).state as string;
async function held(hh: string, uid: string, seed: string) {
  const f = await fullFlow(w, S, { hh, until: "acquired" });
  w.pacs.registerStudyPatient(uid, "somebody-else");
  const r = await w.app.ingestStudy(f.tech, f.examId, one(uid, seed));
  assert.equal(r.state, "STUDY_HOLD");
  return f;
}

test("a held study is listed with its reason; after the archive is corrected, checking again links it and releases the hold", async () => {
  const f = await held("09", "1.5.1", "AAA1");
  const list = await w.app.heldStudies(who.tech(S.orgId));
  assert.deepEqual(list.filter((x) => x.examId === f.examId).map((x) => x.outcome), ["PATIENT_MISMATCH"]);
  const c = await w.app.studyCandidates(who.tech(S.orgId), f.examId);
  assert.deepEqual(c.studies.map((s) => [s.studyInstanceUid, s.patientMatches, s.rejected]), [["1.5.1", false, false]]);
  assert.equal((await w.app.syncStudy(f.tech, f.examId) as { state: string }).state, "STUDY_HOLD", "unchanged archive keeps the hold");
  w.pacs.registerStudyPatient("1.5.1", S.patientKey);
  const ok = await w.app.syncStudy(f.tech, f.examId) as { outcome: string; state: string };
  assert.deepEqual([ok.outcome, ok.state], ["MATCHED", "IMAGES_RECEIVED"]);
  assert.equal(await state(f.examId), "IMAGES_RECEIVED");
});

test("a wrong study can be set aside with a reason; it is never matched or accepted again, and a second mismatch holds again", async () => {
  const f = await held("10", "1.5.2", "AAA2");
  await rejectsCode(w.app.rejectStudy(f.tech, f.examId, { studyInstanceUid: "1.5.2", reason: " " }), "REASON_REQUIRED");
  await rejectsCode(w.app.rejectStudy(f.tech, f.examId, { studyInstanceUid: "1.5.999", reason: "not ours" }), "NOT_FOUND");
  await rejectsCode(w.app.rejectStudy(who.reception(S.orgId), f.examId, { studyInstanceUid: "1.5.2", reason: "wrong patient" }), "FORBIDDEN");
  const r = await w.app.rejectStudy(f.tech, f.examId, { studyInstanceUid: "1.5.2", reason: "scanned the wrong person" }) as { rejected: boolean; outcome: string };
  assert.deepEqual([r.rejected, r.outcome], [true, "NO_STUDY_YET"]);
  assert.equal(await state(f.examId), "ACQUIRED");
  await rejectsCode(w.app.ingestStudy(f.tech, f.examId, one("1.5.2", "AAA2")), "STUDY_REJECTED_FOR_EXAM");
  await rejectsCode(w.app.rejectStudy(f.tech, f.examId, { studyInstanceUid: "1.5.2", reason: "again" }), "STUDY_NOT_ON_HOLD");
  w.pacs.registerStudyPatient("1.5.3", "another-person");
  assert.equal((await w.app.ingestStudy(f.tech, f.examId, one("1.5.3", "AAA3"))).state, "STUDY_HOLD");
  assert.equal(await state(f.examId), "STUDY_HOLD", "the second hold really happens");
  await w.app.rejectStudy(f.tech, f.examId, { studyInstanceUid: "1.5.3", reason: "wrong person again" });
  w.pacs.registerStudyPatient("1.5.4", S.patientKey);
  const good = await w.app.ingestStudy(f.tech, f.examId, one("1.5.4", "AAA4"));
  assert.deepEqual([good.outcome, good.state], ["MATCHED", "IMAGES_RECEIVED"]);
  const audit = await w.db.system(async (c) => (await c.query("select count(*)::int n from audit_log where entity_id=$1 and action='STUDY_REJECTED'", [f.examId])).rows[0].n);
  assert.equal(audit, 2);
});

test("two people setting the same study aside: one succeeds, the other is told it is no longer on hold", async () => {
  const f = await held("11", "1.5.5", "AAA5");
  const rs = await Promise.allSettled([1, 2, 3].map(() => w.app.rejectStudy(f.tech, f.examId, { studyInstanceUid: "1.5.5", reason: "wrong person" })));
  assert.equal(rs.filter((r) => r.status === "fulfilled").length, 1);
  for (const r of rs) if (r.status === "rejected") assert.equal((r.reason as { code: string }).code, "STUDY_NOT_ON_HOLD");
});

const connect = async (s: Site, path: string) => {
  await w.app.putSecret(who.admin(s.orgId), "orthanc-user", "kx"); await w.app.putSecret(who.admin(s.orgId), "orthanc-pass", "synthetic-pass");
  await w.app.setPacsConnection(who.admin(s.orgId), { config: { baseUrl: `http://127.0.0.1:${(qido.address() as AddressInfo).port}/${path}`, auth: { type: "basic", usernameRef: "secret://orthanc-user", passwordRef: "secret://orthanc-pass" } } as never, enabled: true });
};

test("images with no order are listed only from an archive that is this centre's alone; another organisation sees none of our holds", async () => {
  const none = await w.app.unmatchedStudies(who.tech(S.orgId), {});
  assert.deepEqual([none.supported, none.studies.length], [false, 0], "the deployment's shared archive is never listed");
  await connect(S, "ours");
  const acc = (await w.db.system((c) => c.query("select accession from exams where org_id=$1 limit 1", [S.orgId]))).rows[0].accession as string;
  archive.push({ uid: "1.6.1", acc: "TYPED-WRONG" }, { uid: "1.6.2", acc });
  const u = await w.app.unmatchedStudies(who.tech(S.orgId), {});
  assert.deepEqual([u.supported, u.studies.map((s) => s.accessionNumber)], [true, ["TYPED-WRONG"]]);
  await rejectsCode(w.app.unmatchedStudies(who.tech(S.orgId), { date: "yesterday" }), "DATE_INVALID");
  const other = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "recon2" });
  assert.equal((await w.app.heldStudies(who.tech(other.orgId))).length, 0);
  await connect(other, "ours/");
  for (const org of [S.orgId, other.orgId]) assert.equal((await w.app.unmatchedStudies(who.tech(org), {})).supported, false, "a shared archive address is not listed to either");
});
