import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { createServer as httpServer } from "node:http";
import { readFileSync, existsSync, writeFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import {
  DicomWebClient, DicomWebPacsAdapter, resolvePacsConnection, validatePacsConfig, buildViewerUrl, isForbiddenAddress,
  EncryptedBlobSecretStore, MemoryBlobStorage, buildWorklistItem, buildSyntheticCt, buildReportSr, buildEncapsulatedPdf, decodePart10, str, tag, newUid, DEFAULT_POLICY,
} from "../src/index.ts";
import type { PacsConnectionConfig, PacsLogger, StudyIdentity } from "../src/index.ts";
import { ingestInstance, integrity, reconcileStudy } from "@kiorly/radiology-domain";

/**
 * REAL archive tests: a local Orthanc container (scripts/orthanc-test-env.sh up). Synthetic DICOM only.
 * If the container is not running the suite is skipped unless KX_REQUIRE_ORTHANC=1 (then it fails), so CI without Docker stays green
 * and a release gate can still demand the real run.
 */
const PLAIN = process.env.KX_ORTHANC_URL ?? "http://127.0.0.1:18042";
const TLS = process.env.KX_ORTHANC_TLS_URL ?? "https://127.0.0.1:18043";
const CERTS = new URL("../../../.tmp-orthanc/", import.meta.url).pathname;
const PHI_NAME = "KXSENTINEL^PHI^NAME", PHI_ACC = "ACC-SENTINEL-77", PHI_ID = "MRN-SENTINEL-9";
const ORG = "org-test";

let up = false;
before(async () => { up = await fetch(`${PLAIN}/system`, { signal: AbortSignal.timeout(2000) }).then((r) => r.status === 401 || r.ok, () => false); if (!up && process.env.KX_REQUIRE_ORTHANC) throw new Error("Orthanc is required but not running"); });
const t = (name: string, fn: () => Promise<void>) => test(name, async (ctx) => { if (!up) return ctx.skip("Orthanc container not running (scripts/orthanc-test-env.sh up)"); await fn(); });

const store = new EncryptedBlobSecretStore(Buffer.alloc(32, 7).toString("base64"), new MemoryBlobStorage(), { KX_SECRET_ORTHANC_USER: "kx", KX_SECRET_ORTHANC_PASS: "kx-test-pass", KX_SECRET_BAD_PASS: "nope" });
const policy = { ...DEFAULT_POLICY, allowInsecureLoopback: true };
const cfg = (o: Partial<PacsConnectionConfig> = {}): PacsConnectionConfig => ({ baseUrl: `${PLAIN}/dicom-web`, auth: { type: "basic", usernameRef: "env:KX_SECRET_ORTHANC_USER", passwordRef: "env:KX_SECRET_ORTHANC_PASS" }, ...o });
const logs: { name: string; f: Record<string, unknown> }[] = [];
const logger: PacsLogger = { event: (name, f) => { logs.push({ name, f: { ...f } }); } };
const client = async (c = cfg()) => new DicomWebClient(await resolvePacsConnection(ORG, c, store, policy), logger);
const study = (): StudyIdentity => ({ studyInstanceUid: newUid(), accessionNumber: PHI_ACC + "-" + Math.floor(Math.random() * 1e9), patientId: PHI_ID, patientName: PHI_NAME, studyDateTime: "2027-01-10T08:00:00Z", patientBirthDate: "19800101", patientSex: "F" });
const orthancDelete = (studyUid: string) => { try { const auth = "kx:kx-test-pass"; const r = JSON.parse(execFileSync("curl", ["-s", "-u", auth, "-d", studyUid, `${PLAIN}/tools/lookup`]).toString()); for (const x of r) execFileSync("curl", ["-s", "-u", auth, "-X", "DELETE", `${PLAIN}${x.Path}`]); } catch { /* best effort cleanup */ } };

t("connect and authenticate against real Orthanc (basic auth from secret references)", async () => {
  const c = await client();
  const p = await c.ping(); assert.equal(p.ok, true);
  assert.ok(logs.some((l) => l.name === "pacs.request" && l.f.op === "qido.studies" && l.f.status === 200));
});

t("STOW-RS store, duplicate detection, QIDO-RS by accession, WADO-RS retrieval is byte-identical, reconcile", async () => {
  const s = study(); const a = new DicomWebPacsAdapter(await client());
  const ct1 = buildSyntheticCt(s), ct2 = buildSyntheticCt(s, { seriesInstanceUid: ct1.seriesInstanceUid, instanceNumber: 2 });
  try {
    const meta = (c: typeof ct1) => ({ sopInstanceUid: c.sopInstanceUid, seriesInstanceUid: c.seriesInstanceUid, studyInstanceUid: s.studyInstanceUid, accessionNumber: s.accessionNumber });
    assert.deepEqual(await ingestInstance(a, ct1.bytes, meta(ct1), integrity(ct1.bytes)), { stored: true, duplicate: false });
    assert.deepEqual(await ingestInstance(a, ct2.bytes, meta(ct2), integrity(ct2.bytes)), { stored: true, duplicate: false });
    assert.deepEqual(await ingestInstance(a, ct1.bytes, meta(ct1), integrity(ct1.bytes)), { stored: false, duplicate: true });
    await assert.rejects(ingestInstance(a, ct1.bytes, meta(ct1), "0".repeat(64)), /do not match/);
    const found = await a.findStudiesByAccession(s.accessionNumber);
    assert.equal(found.length, 1); assert.equal(found[0]!.studyInstanceUid, s.studyInstanceUid);
    assert.equal(found[0]!.instanceCount, 2); assert.equal(found[0]!.seriesCount, 1); assert.equal(found[0]!.modality, "CT"); assert.equal(found[0]!.patientKey, PHI_ID);
    assert.equal(reconcileStudy({ accessionNumber: s.accessionNumber, patientKey: PHI_ID }, found), "MATCHED");
    assert.equal(reconcileStudy({ accessionNumber: s.accessionNumber, patientKey: "someone-else" }, found), "PATIENT_MISMATCH");
    assert.deepEqual(await a.findStudiesByAccession("NO-SUCH-ACCESSION"), []);
    const back = await a.client.retrieveStudy(s.studyInstanceUid);
    assert.equal(back.length, 2);
    const sops = back.map((b) => str(decodePart10(b).data, tag(0x8, 0x18))).sort();
    assert.deepEqual(sops, [ct1.sopInstanceUid, ct2.sopInstanceUid].sort());
    const md = await a.client.retrieveMetadata(s.studyInstanceUid); assert.equal(md.length, 2);
    const series = await a.client.searchSeries(s.studyInstanceUid); assert.equal(series.length, 1);
  } finally { orthancDelete(s.studyInstanceUid); }
});

t("report attach-back: Basic Text SR (Arabic preserved) and Encapsulated PDF are stored in the same study and read back", async () => {
  const s = study(); const c = await client(); const a = new DicomWebPacsAdapter(c); const ct = buildSyntheticCt(s);
  try {
    await a.store({ sopInstanceUid: ct.sopInstanceUid, seriesInstanceUid: ct.seriesInstanceUid, studyInstanceUid: s.studyInstanceUid, accessionNumber: s.accessionNumber, sha256: "x", byteLength: ct.bytes.length, bytes: ct.bytes });
    const sr = buildReportSr(s, { reportId: "r1", versionNo: 2, releasedAt: "2027-01-10T09:30:00Z", verified: true, technique: "CT chest", findings: "لا توجد آفات. No acute findings.", impression: "طبيعي / Normal", sealSha256: "ab".repeat(32) });
    assert.deepEqual(await c.store([sr.bytes], s.studyInstanceUid), { stored: 1, failed: 0 });
    const pdf = buildEncapsulatedPdf(s, Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF"), "Report");
    assert.deepEqual(await c.store([pdf.bytes], s.studyInstanceUid), { stored: 1, failed: 0 });
    const series = await c.searchSeries(s.studyInstanceUid);
    const mods = series.map((x) => x["00080060"]?.Value?.[0]).sort(); assert.deepEqual(mods, ["CT", "DOC", "SR"]);
    const all = (await c.retrieveStudy(s.studyInstanceUid)).map((b) => decodePart10(b).data);
    const srBack = all.find((d) => str(d, tag(0x8, 0x60)) === "SR")!;
    const items = (srBack.get(tag(0x40, 0xa730))!.value as Map<number, any>[]);
    const texts = items.map((i) => i.get(tag(0x40, 0xa160)).value as string);
    assert.ok(texts.includes("لا توجد آفات. No acute findings.")); assert.ok(texts.includes("طبيعي / Normal"));
    assert.equal(str(srBack, tag(0x8, 0x50)), s.accessionNumber); assert.equal(str(srBack, tag(0x20, 0xd)), s.studyInstanceUid);
    const pdfBack = all.find((d) => str(d, tag(0x8, 0x60)) === "DOC")!; assert.equal((pdfBack.get(tag(0x42, 0x11))!.value as Buffer).subarray(0, 5).toString(), "%PDF-");
    // Orthanc itself parsed the objects we wrote (independent decoder)
    const orthancTags = execFileSync("curl", ["-s", "-u", "kx:kx-test-pass", `${PLAIN}/dicom-web/studies/${s.studyInstanceUid}/metadata`]).toString();
    assert.ok(/11528-7/.test(orthancTags) && /Radiology Report/.test(orthancTags));
  } finally { orthancDelete(s.studyInstanceUid); }
});

t("viewer launch: OHIF-style URL carries only the Study Instance UID (never patient data) and rejects unsafe templates", async () => {
  const s = study(); const u = buildViewerUrl("https://viewer.clinic.example/viewer?StudyInstanceUIDs={studyUid}#token={token}", s.studyInstanceUid, "tok.en");
  assert.equal(u, `https://viewer.clinic.example/viewer?StudyInstanceUIDs=${s.studyInstanceUid}#token=tok.en`);
  assert.ok(!u.includes(PHI_ID) && !u.includes(PHI_ACC));
  assert.throws(() => buildViewerUrl("https://v/x?u={studyUid}", "1.2.3; drop table"), /invalid DICOM UID/);
  assert.throws(() => validatePacsConfig(cfg({ viewer: { urlTemplate: "http://viewer.example/?s={studyUid}" } }), policy), /HTTPS/);
  assert.throws(() => validatePacsConfig(cfg({ viewer: { urlTemplate: "https://viewer.example/?s={patientName}&{studyUid}" } }), policy), /placeholders/);
  assert.throws(() => validatePacsConfig(cfg({ viewer: { urlTemplate: "https://user:pw@viewer.example/?s={studyUid}" } }), policy), /credentials/);
});

t("auth errors: wrong password and no credentials are PACS_AUTH, with no secret and no response body in the message", async () => {
  const bad = new DicomWebClient(await resolvePacsConnection(ORG, cfg({ auth: { type: "basic", usernameRef: "env:KX_SECRET_ORTHANC_USER", passwordRef: "env:KX_SECRET_BAD_PASS" } }), store, policy), logger);
  await assert.rejects(bad.ping(), (e: any) => e.code === "PACS_AUTH" && !/nope|kx-test-pass/.test(e.message));
  const none = new DicomWebClient(await resolvePacsConnection(ORG, cfg({ auth: { type: "none" } }), store, policy), logger);
  await assert.rejects(none.ping(), (e: any) => e.code === "PACS_AUTH");
  assert.ok(logs.some((l) => l.name === "pacs.error" && l.f.code === "PACS_AUTH"));
});

t("unreachable archive and a hung archive: PACS_UNAVAILABLE and PACS_TIMEOUT (hard deadline)", async () => {
  const closed = new DicomWebClient(await resolvePacsConnection(ORG, cfg({ baseUrl: "http://127.0.0.1:1/dicom-web", timeoutMs: 1500 }), store, policy), logger);
  await assert.rejects(closed.ping(), (e: any) => e.code === "PACS_UNAVAILABLE");
  // black hole: accepts the TCP connection and never answers
  const hole = createServer((sock) => { sock.on("error", () => undefined); }); await new Promise<void>((r) => hole.listen(0, "127.0.0.1", r));
  const port = (hole.address() as { port: number }).port; const t0 = Date.now();
  try {
    const hung = new DicomWebClient(await resolvePacsConnection(ORG, cfg({ baseUrl: `http://127.0.0.1:${port}/dicom-web`, timeoutMs: 700 }), store, policy), logger);
    await assert.rejects(hung.ping(), (e: any) => e.code === "PACS_TIMEOUT"); assert.ok(Date.now() - t0 < 3000);
  } finally { hole.close(); }
  // the REAL Orthanc frozen with docker pause
  let docker = true; try { execFileSync("docker", ["pause", "kx-orthanc-test"], { stdio: "ignore" }); } catch { docker = false; }
  if (docker) {
    try { const frozen = new DicomWebClient(await resolvePacsConnection(ORG, cfg({ timeoutMs: 800 }), store, policy), logger); await assert.rejects(frozen.ping(), (e: any) => e.code === "PACS_TIMEOUT"); }
    finally { execFileSync("docker", ["unpause", "kx-orthanc-test"], { stdio: "ignore" }); }
    for (let i = 0; i < 30; i++) { try { await (await client()).ping(); break; } catch { await new Promise((r) => setTimeout(r, 300)); } }
    await (await client()).ping(); // recovers
  }
});

t("server error and garbage answers: 503 is PACS_UNAVAILABLE, 400 is PACS_REJECTED, non-DICOM-JSON is rejected", async () => {
  let mode = 503;
  const s = httpServer((req, res) => { if (mode === 200) { res.writeHead(200, { "content-type": "application/dicom+json" }); return res.end("<html>not json</html>"); } res.writeHead(mode); res.end("internal secret detail " + PHI_NAME); });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r)); const base = `http://127.0.0.1:${(s.address() as { port: number }).port}/dicom-web`;
  try {
    const c = new DicomWebClient(await resolvePacsConnection(ORG, cfg({ baseUrl: base }), store, policy), logger);
    await assert.rejects(c.ping(), (e: any) => e.code === "PACS_UNAVAILABLE" && !e.message.includes(PHI_NAME));
    mode = 400; await assert.rejects(c.ping(), (e: any) => e.code === "PACS_REJECTED" && !e.message.includes(PHI_NAME));
    mode = 200; await assert.rejects(c.ping(), (e: any) => e.code === "PACS_REJECTED");
  } finally { s.close(); }
});

t("TLS: mutual TLS with a pinned CA works against real Orthanc; untrusted CA, missing client certificate and hostname mismatch are refused", async () => {
  if (!existsSync(CERTS + "ca.pem")) return;
  const mem = new MemoryBlobStorage(); const sec = new EncryptedBlobSecretStore(Buffer.alloc(32, 9).toString("base64"), mem, { KX_SECRET_ORTHANC_USER: "kx", KX_SECRET_ORTHANC_PASS: "kx-test-pass" });
  await sec.put(ORG, "ca", readFileSync(CERTS + "ca.pem", "utf8")); await sec.put(ORG, "other-ca", readFileSync(CERTS + "other-ca.pem", "utf8"));
  await sec.put(ORG, "client-cert", readFileSync(CERTS + "client.crt", "utf8")); await sec.put(ORG, "client-key", readFileSync(CERTS + "client.key", "utf8"));
  assert.ok(!JSON.stringify([...mem.rows.values()].map((b) => b.toString("utf8"))).includes("BEGIN CERTIFICATE"), "secrets are stored encrypted");
  const base = (o: Partial<PacsConnectionConfig>): PacsConnectionConfig => ({ baseUrl: `${TLS}/dicom-web`, auth: { type: "basic", usernameRef: "env:KX_SECRET_ORTHANC_USER", passwordRef: "env:KX_SECRET_ORTHANC_PASS" }, timeoutMs: 5000, ...o });
  const mk = async (c: PacsConnectionConfig) => new DicomWebClient(await resolvePacsConnection(ORG, c, sec, policy), logger);
  const good = base({ tls: { caRef: "secret://ca", clientCertRef: "secret://client-cert", clientKeyRef: "secret://client-key" } });
  assert.equal((await (await mk(good)).ping()).ok, true);
  await assert.rejects((await mk(base({ tls: { caRef: "secret://other-ca", clientCertRef: "secret://client-cert", clientKeyRef: "secret://client-key" } }))).ping(), (e: any) => e.code === "PACS_TLS");
  await assert.rejects((await mk(base({ tls: { clientCertRef: "secret://client-cert", clientKeyRef: "secret://client-key" } }))).ping(), (e: any) => e.code === "PACS_TLS"); // system roots do not trust the test CA
  await assert.rejects((await mk(base({ tls: { caRef: "secret://ca" } }))).ping(), (e: any) => e.code === "PACS_TLS" || e.code === "PACS_UNAVAILABLE"); // server demands a client certificate
  await assert.rejects((await mk({ ...good, tls: { ...good.tls, servername: "wrong.example" } })).ping(), (e: any) => e.code === "PACS_TLS");
});

t("PHI never appears in logs or error messages; log fields are a closed set", async () => {
  const c = await client(); const s = study();
  await c.searchStudies({ accessionNumber: s.accessionNumber, patientId: PHI_ID }).catch(() => undefined);
  await c.store([buildSyntheticCt(s).bytes]).then(() => undefined, () => undefined);
  const bad = new DicomWebClient(await resolvePacsConnection(ORG, cfg({ auth: { type: "basic", usernameRef: "env:KX_SECRET_ORTHANC_USER", passwordRef: "env:KX_SECRET_BAD_PASS" } }), store, policy), logger);
  const err = await bad.searchStudies({ accessionNumber: s.accessionNumber, patientId: PHI_ID }).then(() => null, (e) => e);
  const dump = JSON.stringify(logs) + String(err?.message ?? "") + String(err?.stack ?? "");
  for (const needle of [PHI_NAME, PHI_ACC, PHI_ID, "kx-test-pass", "nope", "Authorization", "Basic "]) assert.ok(!dump.includes(needle), `leaked ${needle}`);
  for (const l of logs) assert.ok(Object.keys(l.f).every((k) => ["op", "status", "code", "ms"].includes(k)));
  orthancDelete(s.studyInstanceUid);
});

test("config validation and SSRF guard (no Orthanc needed)", async () => {
  assert.throws(() => validatePacsConfig({ baseUrl: "http://pacs.example/dicom-web", auth: { type: "bearer", tokenRef: "secret://t" } }), /HTTPS/);
  assert.throws(() => validatePacsConfig({ baseUrl: "https://169.254.169.254/latest", auth: { type: "bearer", tokenRef: "secret://t" } }), /not allowed/);
  assert.throws(() => validatePacsConfig({ baseUrl: "https://pacs.example/dicom-web", auth: { type: "basic", usernameRef: "admin", passwordRef: "hunter2" } }), /secret reference/);
  assert.throws(() => validatePacsConfig({ baseUrl: "https://pacs.example/dicom-web", auth: { type: "bearer", tokenRef: "env:PATH" } }), /secret reference/);
  assert.throws(() => validatePacsConfig({ baseUrl: "https://pacs.example/dicom-web", auth: { type: "none" } }), /loopback or with a client certificate/);
  assert.throws(() => validatePacsConfig({ baseUrl: "https://u:p@pacs.example/", auth: { type: "bearer", tokenRef: "secret://t" } }), /credentials/);
  assert.throws(() => validatePacsConfig({ baseUrl: "https://pacs.example/?a=1", auth: { type: "bearer", tokenRef: "secret://t" } }), /query/);
  assert.throws(() => validatePacsConfig({ baseUrl: "https://pacs.example/", auth: { type: "bearer", tokenRef: "secret://t" }, timeoutMs: 5 }), /timeoutMs/);
  assert.throws(() => validatePacsConfig({ baseUrl: "https://pacs.example/", auth: { type: "bearer", tokenRef: "secret://t" }, tls: { clientCertRef: "secret://c" } }), /both/);
  assert.throws(() => validatePacsConfig({ baseUrl: "https://pacs.other/", auth: { type: "bearer", tokenRef: "secret://t" } }, { ...DEFAULT_POLICY, allowedHosts: ["pacs.example"] }), /allow-list/);
  validatePacsConfig({ baseUrl: "https://pacs.example/dicom-web", auth: { type: "bearer", tokenRef: "secret://t" }, worklist: { calledAet: "KXMWL", callingAet: "KXGW", host: "10.0.0.5", port: 11112 } });
  for (const ip of ["169.254.169.254", "100.100.100.200", "0.0.0.0", "fe80::1", "::ffff:169.254.169.254", "fd00:ec2::254"]) assert.ok(isForbiddenAddress(ip), ip);
  for (const ip of ["10.1.2.3", "192.168.1.5", "172.16.0.9", "8.8.8.8", "::1"]) assert.ok(!isForbiddenAddress(ip), ip);
  // a hostname that resolves to a forbidden address is refused at connect time
  const c = new DicomWebClient({ baseUrl: "http://169.254.169.254.nip.invalid/x", timeoutMs: 800, maxResponseBytes: 1000 });
  await assert.rejects(c.ping(), (e: any) => e.code === "PACS_UNAVAILABLE" || e.code === "PACS_CONFIG");
});

test("managed archive: plain HTTP only for the deployment's own archive host and only from the organisation it is bound to; any other organisation is refused it", () => {
  const pol = { ...DEFAULT_POLICY, managedArchives: { orthanc: "org-a" } };
  const c = { baseUrl: "http://orthanc:8042/dicom-web", auth: { type: "basic" as const, usernameRef: "env:KX_SECRET_ORTHANC_USER", passwordRef: "env:KX_SECRET_ORTHANC_PASS" } };
  assert.doesNotThrow(() => validatePacsConfig(c, pol, "org-a"));
  assert.throws(() => validatePacsConfig(c, pol, "org-b"), /another organisation/);
  assert.throws(() => validatePacsConfig({ ...c, baseUrl: "https://orthanc/dicom-web" }, pol, "org-b"), /another organisation/, "the scheme does not matter: the host is bound");
  assert.throws(() => validatePacsConfig(c, pol), /another organisation/, "no organisation, no managed archive");
  assert.throws(() => validatePacsConfig({ ...c, baseUrl: "http://pacs.example/dicom-web" }, pol, "org-a"), /HTTPS/, "plain HTTP stays refused for any other host");
  assert.throws(() => validatePacsConfig(c, DEFAULT_POLICY, "org-a"), /HTTPS/, "without the operator's binding the internal host is just a plain-HTTP host");
});

test("secret store: tenant-scoped, encrypted at rest, tamper-evident, env references limited to the KX_SECRET_ prefix", async () => {
  const mem = new MemoryBlobStorage(); const s = new EncryptedBlobSecretStore(Buffer.alloc(32, 1).toString("base64"), mem, { KX_SECRET_A: "va", RM_TOKEN_SECRET: "super-secret" });
  const ref = await s.put("orgA", "pacs-pass", "p@ss"); assert.equal(ref, "secret://pacs-pass");
  assert.equal(await s.resolve("orgA", ref), "p@ss");
  await assert.rejects(s.resolve("orgB", ref), (e: any) => e.code === "SECRET_NOT_FOUND");
  const row = mem.rows.get("orgA|pacs-pass")!; mem.rows.set("orgB|pacs-pass", Buffer.from(row));
  await assert.rejects(s.resolve("orgB", ref), (e: any) => e.code === "SECRET_UNREADABLE"); // blob copied to another tenant fails to decrypt
  assert.ok(!row.toString("utf8").includes("p@ss"));
  const flipped = Buffer.from(row); flipped[flipped.length - 1]! ^= 1; mem.rows.set("orgA|pacs-pass", flipped);
  await assert.rejects(s.resolve("orgA", ref), (e: any) => e.code === "SECRET_UNREADABLE");
  // Truncated auth tag must be refused (authTagLength: 16), not accepted as a short GCM tag.
  mem.rows.set("orgA|pacs-pass", row.subarray(0, 20));
  await assert.rejects(s.resolve("orgA", ref), (e: any) => e.code === "SECRET_UNREADABLE");
  mem.rows.set("orgA|pacs-pass", row);
  assert.equal(await s.resolve("orgA", ref), "p@ss");
  assert.equal(await s.resolve("orgA", "env:KX_SECRET_A"), "va");
  await assert.rejects(s.resolve("orgA", "env:RM_TOKEN_SECRET"), (e: any) => e.code === "SECRET_REF_INVALID");
  assert.throws(() => new EncryptedBlobSecretStore("short", mem), /32 bytes/);
});

t("modality worklist: a real DICOM C-FIND (Orthanc SCU to the Orthanc worklist SCP) returns the item we generated; an unscheduled accession returns nothing", async () => {
  const dir = CERTS + "worklists/"; if (!existsSync(dir)) return;
  const item = buildWorklistItem({ accessionNumber: "KX-MWL-TEST-1", patientId: "P-MWL", patientName: "TEST^WORKLIST", patientBirthDate: "19900101", patientSex: "F", modality: "CT", scheduledStartIso: "2027-02-03T09:30:00Z", scheduledStationAet: "CT_ROOM1", requestedProcedureId: "RP1", procedureDescription: "CT chest" });
  const file = dir + item.fileName; writeFileSync(file, item.bytes);
  const find = (acc: string) => JSON.parse(execFileSync("curl", ["-s", "-u", "kx:kx-test-pass", "-H", "content-type: application/json", "-d", JSON.stringify({ Level: "Study", Query: { AccessionNumber: acc, PatientName: "*", ScheduledProcedureStepSequence: [{ Modality: "CT", ScheduledStationAETitle: "*" }] } }), `${PLAIN}/modalities/self/find-worklist`]).toString());
  try {
    await new Promise((r) => setTimeout(r, 500));
    const hit = find("KX-MWL-TEST-1"); if (hit.HttpStatus === 500 && /presentation context/.test(JSON.stringify(hit))) return; // worklist plugin not enabled on this Orthanc
    assert.equal(hit.length, 1); assert.equal(hit[0].PatientName, "TEST^WORKLIST"); assert.equal(hit[0].ScheduledProcedureStepSequence[0].ScheduledStationAETitle, "CT_ROOM1");
    assert.deepEqual(find("KX-NOT-SCHEDULED"), []);
  } finally { rmSync(file, { force: true }); }
});

t("OHIF (Orthanc OHIF plugin) serves the viewer page for the URL shape we generate (StudyInstanceUIDs query)", async () => {
  const r = await fetch(buildViewerUrl("http://127.0.0.1:18042/ohif/viewer?StudyInstanceUIDs={studyUid}", newUid()), { headers: { authorization: "Basic " + Buffer.from("kx:kx-test-pass").toString("base64") } });
  if (r.status === 404) return; // OHIF plugin not enabled
  assert.equal(r.status, 200); assert.match(r.headers.get("content-type") ?? "", /text\/html/); assert.match(await r.text(), /OHIF/i);
});

t("R01: QIDO-RS patient-level search returns the patient's archive studies with date, and nobody else's", async () => {
  const pid = `PK-PRIOR-${Math.floor(Math.random() * 1e9)}`;
  const s1 = { ...study(), patientId: pid }, s2 = { ...study(), patientId: pid }, other = study();
  const a = new DicomWebPacsAdapter(await client());
  const put = async (s: ReturnType<typeof study>) => { const ct = buildSyntheticCt(s); await ingestInstance(a, ct.bytes, { sopInstanceUid: ct.sopInstanceUid, seriesInstanceUid: ct.seriesInstanceUid, studyInstanceUid: s.studyInstanceUid, accessionNumber: s.accessionNumber }, integrity(ct.bytes)); };
  try {
    await put(s1); await put(s2); await put(other);
    const found = await a.findStudiesByPatient(pid);
    assert.deepEqual(found.map((x) => x.studyInstanceUid).sort(), [s1.studyInstanceUid, s2.studyInstanceUid].sort());
    assert.ok(found.every((x) => x.patientKey === pid && x.modality === "CT" && x.studyDate === "2027-01-10"), JSON.stringify(found[0]));
    assert.deepEqual(await a.findStudiesByPatient(`PK-NOBODY-${Math.random()}`), []);
    assert.ok(!JSON.stringify(logs).includes(pid), "the patient key never reaches the logs");
  } finally { for (const s of [s1, s2, other]) orthancDelete(s.studyInstanceUid); }
});
