// R06/E47 with the real scanner: a patient upload is scanned by ClamAV (engines clamd adapter over the TCP stream transport, local container): a clean
// DICOM is scanned and stored, and a scanner that cannot be reached refuses the upload (fail closed). Skipped without the container
// unless KX_REQUIRE_CLAMAV=1. Outside production the engines run a real vendor adapter in sandbox mode (live mode is production only).
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { createHash } from "node:crypto";
import { buildSyntheticCt, tcpStreamTransport } from "@kiorly/radiology-adapters";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

const PORT = Number(process.env.KX_CLAMAV_PORT ?? 13310);
let up = false; let w: World; let S: Site;
const adm = () => who.admin(S.orgId), me = () => who.patient(S.orgId, S.patientKey);
const study = (uid: string, name = "SYN^THETIC") => ({ studyInstanceUid: uid, accessionNumber: "EXT1", patientId: "EXT-ID", patientName: name, studyDateTime: "2026-10-01T08:00:00Z" });
const inst = (ct: { bytes: Buffer; sopInstanceUid: string }) => ({ sopInstanceUid: ct.sopInstanceUid, bytes: ct.bytes.toString("base64"), declaredSha256: createHash("sha256").update(ct.bytes).digest("hex") });
before(async () => {
  up = await new Promise<boolean>((r) => { const s = net.connect({ host: "127.0.0.1", port: PORT }); s.once("connect", () => { s.destroy(); r(true); }); s.once("error", () => r(false)); });
  if (!up) { if (process.env.KX_REQUIRE_CLAMAV) throw new Error("the ClamAV container is required (scripts/clamav-test-env.sh up)"); return; }
  w = await createWorld(() => ({ providerStream: tcpStreamTransport({ allowedHosts: ["127.0.0.1"] }) as never }));
  S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "clam" });
  await w.app.setConfig({ ...adm(), role: "KIORLY_ADMIN" }, "flags", { enabled: ["radiology.enabled", "radiology.marketplace", "radiology.upload_scan"], gateEvidence: { "radiology.enabled": "G", "radiology.marketplace": "G", "radiology.upload_scan": "G-test" } }, "scanner on");
});
after(async () => { await w?.close(); });

test("ClamAV scans patient uploads: a clean DICOM is scanned CLEAN by clamd and stored; an unreachable scanner refuses (fail closed)", async (ctx) => {
  if (!up) return ctx.skip("ClamAV container not running");
  await w.app.providerSettings(adm(), "malware_scan", { mode: "sandbox", adapter: "clamd", settings: { host: "127.0.0.1", port: String(PORT) } });
  const s = await w.app.patientStartUpload(me(), { studyInstanceUid: "1.2.840.66.1", modality: "CT", studyDate: "2026-10-01" });
  const clean = buildSyntheticCt(study("1.2.840.66.1"));
  assert.equal((await w.app.patientAddUpload(me(), s.importId, { seriesInstanceUid: clean.seriesInstanceUid, instances: [inst(clean)] })).stored, 1);
  const scans = (await w.db.system((c) => c.query("select verdict, accepted, adapter_id from upload_scans where org_id=$1 order by id", [S.orgId]))).rows;
  assert.deepEqual(scans.map((x) => [x.verdict, x.accepted, x.adapter_id]), [["CLEAN", true, "clamd"]]);
  /* EICAR detection by the real clamd is covered in packages/adapters/test/clamav.test.ts: ClamAV's EICAR test signature matches the string at the start of a
     file, so a DICOM carrying it inside a tag is not a detection test (the simulated scanner matches anywhere and is tested in outside-uploads) */
  await w.app.providerSettings(adm(), "malware_scan", { mode: "sandbox", adapter: "clamd", settings: { host: "127.0.0.1", port: "1" } });
  const again = buildSyntheticCt(study("1.2.840.66.1"));
  await rejectsCode(w.app.patientAddUpload(me(), s.importId, { seriesInstanceUid: again.seriesInstanceUid, instances: [inst(again)] }), "UPLOAD_NOT_VERIFIED_CLEAN");
});
