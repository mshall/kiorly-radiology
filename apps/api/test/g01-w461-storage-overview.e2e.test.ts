// G01 S09 R037 (show quotas) and R039 (show cost per study): the storage overview reads the centre's own quota and rates plus the sizes recorded at ingest.
// Synthetic data only, private Postgres. Unknown stays unknown: no quota, no rates or no recorded size is never shown as zero.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildSite, createWorld, fullFlow, rejectsCode, who, dicomLike, integrity } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site; let f: Awaited<ReturnType<typeof fullFlow>>;
before(async () => {
  w = await createWorld(); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "sto" });
  f = await fullFlow(w, S, { hh: "09" }); await w.app.releaseReport(f.rad, f.reportId);
});
after(async () => { await w.close(); });
const admin = () => who.admin(S.orgId);
const MONTH = new Date().toISOString().slice(0, 7); // audit rows carry the database clock, not the test clock
const view = (month = MONTH) => w.app.imagingStorageOverview(admin(), { month });

test("without a configured quota or rates nothing is shown as zero: the sizes are real, the quota and the cost say why they are absent", async () => {
  const o = await view();
  assert.deepEqual([o.usage.studies, o.usage.usedBytes, o.usage.kind], [1, 140, "ACTUAL"]);
  assert.equal(o.quota.configured, false); assert.match((o.quota as { reason: string }).reason, /quota/);
  assert.equal(o.cost.configured, false); assert.equal(o.cost.costPerStudyMinor, undefined);
});

test("a finite quota is shown with its state, remaining bytes and the commitment text; usage comes from the bytes ingested", async () => {
  await w.app.setConfig(admin(), "imaging_storage_quota", { quotaBytes: 1000, alertAtBps: 1000 }, "quota agreed");
  let q = (await view()).quota as Record<string, unknown>;
  assert.deepEqual([q.configured, q.state, q.usedBytes, q.quotaBytes, q.usedBps, q.remainingBytes, q.kind], [true, "ALERT", 140, 1000, 1400, 860, "ACTUAL"]);
  assert.equal(q.action, "REVIEW_TIERING_OR_EXPAND_QUOTA");
  await w.app.setConfig(admin(), "imaging_storage_quota", { quotaBytes: 100, alertAtBps: 8000 }, "smaller quota");
  q = (await view()).quota as Record<string, unknown>;
  assert.deepEqual([q.state, q.remainingBytes], ["EXCEEDED", 0]);
  await w.app.setConfig(admin(), "imaging_storage_quota", { quotaBytes: 1024 ** 3, alertAtBps: 8000 }, "one gibibyte");
  q = (await view()).quota as Record<string, unknown>;
  assert.equal(q.state, "OK"); assert.match(String(q.commitment), /GiB/);
});

test("an open-ended or malformed quota and malformed rates cannot be configured", async () => {
  for (const bad of [{ quotaBytes: Infinity, alertAtBps: 8000 }, { quotaBytes: 0, alertAtBps: 8000 }, { quotaBytes: "unlimited", alertAtBps: 8000 }, { quotaBytes: 100, alertAtBps: 10000 }]) await rejectsCode(w.app.setConfig(admin(), "imaging_storage_quota", bad, "bad"), "INVALID_CONFIG");
  await rejectsCode(w.app.setConfig(admin(), "imaging_cost_rates", { managementPerStudyMinor: -1 }, "bad"), "INVALID_CONFIG");
  await rejectsCode(w.app.setConfig(admin(), "imaging_cost_rates", { invented: 1 }, "bad"), "INVALID_CONFIG");
});

test("cost per study: the known categories are shown per study, the total and the per-study cost stay null while retrieval and egress volumes are not measured", async () => {
  await w.app.setConfig(admin(), "imaging_cost_rates", { managementPerStudyMinor: 100, reportingPerStudyMinor: 50, storagePerGibMonthMinor: { HOT: 1000 }, archiveRetrievalPerGibMinor: 10, egressPerGibMinor: 10, externalPacsPerStudyMinor: 0 }, "rates");
  const c = (await view()).cost;
  assert.equal(c.configured, true); assert.equal(c.reportedStudies, 1);
  const line = (cat: string) => c.lines!.find((l) => l.category === cat)!;
  assert.deepEqual([line("MANAGEMENT").valueMinor, line("REPORTING").valueMinor, line("STORAGE").valueMinor, line("EXTERNAL_PACS").valueMinor], [100, 50, 1, 0]);
  assert.deepEqual([line("ARCHIVE_RETRIEVAL").kind, line("EGRESS").kind, line("ARCHIVE_RETRIEVAL").valueMinor, line("EGRESS").valueMinor], ["UNKNOWN", "UNKNOWN", null, null]);
  assert.deepEqual([c.totalMinor, c.costPerStudyMinor, c.knownPartMinor, c.knownPartPerStudyMinor], [null, null, 151, 151]);
});

test("a study whose size was not recorded makes the used figure a lower bound and the storage line unknown, never a smaller exact number", async () => {
  // a study pulled from an outside PACS (or ingested before sizes were recorded) has no size: simulate it on a second study of this centre
  const f3 = await fullFlow(w, S, { hh: "11" });
  await w.db.system((c) => c.query("update study_refs set bytes=null where study_instance_uid=$1", [f3.studyUid]));
  const o = await view();
  assert.deepEqual([o.usage.studies, o.usage.withRecordedSize, o.usage.withoutRecordedSize, o.usage.usedBytes, o.usage.kind], [2, 1, 1, 140, "LOWER_BOUND"]);
  assert.equal((o.quota as { kind: string }).kind, "LOWER_BOUND");
  const storage = o.cost.lines!.find((l) => l.category === "STORAGE")!;
  assert.deepEqual([storage.kind, storage.valueMinor], ["UNKNOWN", null]);
  assert.equal(o.cost.knownPartMinor, 150 + 0, "management and reporting plus the external line only, the storage line is not guessed");
});

test("a second batch for the same study adds its bytes; a repeated instance adds nothing", async () => {
  const f2 = await fullFlow(w, S, { hh: "10", until: "acquired" });
  const uid = `1.2.${randomUUID().slice(0, 6)}`; w.pacs.registerStudyPatient(uid, S.patientKey);
  const a = dicomLike("BBBB"), b = new Uint8Array(60).fill(7); b.set(dicomLike("CCCC").slice(0, 140 > 60 ? 60 : 140));
  const inst = (n: number, bytes: Uint8Array) => ({ sopInstanceUid: `${uid}.1.${n}`, bytes, declaredSha256: integrity(bytes) });
  const before = (await view()).usage.usedBytes;
  await w.app.ingestStudy(f2.tech, f2.examId, { studyInstanceUid: uid, seriesInstanceUid: `${uid}.1`, instances: [inst(1, a)] });
  assert.equal((await view()).usage.usedBytes, before + 140);
  await w.app.ingestStudy(f2.tech, f2.examId, { studyInstanceUid: uid, seriesInstanceUid: `${uid}.1`, instances: [inst(1, a), inst(2, b)] });
  assert.equal((await view()).usage.usedBytes, before + 140 + 60, "the repeated instance is not counted twice");
});

test("more instances added to a study whose size was never recorded do not make its size look known", async () => {
  const f4 = await fullFlow(w, S, { hh: "12", until: "acquired" });
  const uid = `1.2.${randomUUID().slice(0, 6)}`; w.pacs.registerStudyPatient(uid, S.patientKey);
  const a = dicomLike("DDDD"), b = dicomLike("EEEE");
  const inst = (n: number, bytes: Uint8Array) => ({ sopInstanceUid: `${uid}.1.${n}`, bytes, declaredSha256: integrity(bytes) });
  await w.app.ingestStudy(f4.tech, f4.examId, { studyInstanceUid: uid, seriesInstanceUid: `${uid}.1`, instances: [inst(1, a)] });
  await w.db.system((c) => c.query("update study_refs set bytes=null where study_instance_uid=$1", [uid]));
  const withoutSize = (await view()).usage.withoutRecordedSize;
  await w.app.ingestStudy(f4.tech, f4.examId, { studyInstanceUid: uid, seriesInstanceUid: `${uid}.1`, instances: [inst(2, b)] });
  assert.equal((await view()).usage.withoutRecordedSize, withoutSize, "a partial size is not a size");
});

test("access and tenancy: finance view is required and another centre sees none of these studies", async () => {
  await rejectsCode(w.app.imagingStorageOverview(who.reception(S.orgId)), "FORBIDDEN");
  await rejectsCode(w.app.imagingStorageOverview(admin(), { month: "2027-13" }), "DATE_INVALID");
  const none = (await view("2001-01")).cost;
  assert.deepEqual([none.reportedStudies, none.knownPartPerStudyMinor, none.costPerStudyMinor], [0, null, null], "no reported study: no per-study figure, never a division by zero");
  const other = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "sto2" });
  const o = await w.app.imagingStorageOverview(who.admin(other.orgId));
  assert.deepEqual([o.usage.studies, o.usage.usedBytes, o.quota.configured, o.cost.configured], [0, 0, false, false]);
});
