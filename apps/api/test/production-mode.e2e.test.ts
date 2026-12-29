// Kiorly Radiology production mode, parity with Kiorly Dental (KD_MODE=production): startup validation lists EVERY problem at once and refuses simulated mode on
// pilot and prod; in production a provider family whose flag is on but that has no sandbox or live adapter fails closed instead of running the simulated fixture.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { buildSite, createWorld, dicomLike, fullFlow, integrity, rejectsCode, who } from "./helpers.ts";
import type { Site, World } from "./helpers.ts";
import { loadRadiologyConfig } from "../src/config.ts";

const good = (o: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({
  RM_MODE: "production", NODE_ENV: "production", KX_ENV: "prod", DATABASE_URL: "postgres://u:p@db:5432/radiology", RM_TOKEN_SECRET: "t".repeat(40), RM_ATTESTATION_SECRET: "a".repeat(40),
  RM_IMAGE_SECRET: "i".repeat(40), RM_SECRETS_KEY: Buffer.alloc(32, 1).toString("base64"), RM_PUBLIC_BASE_URL: "https://radiology.example", ...o,
});
const problems = (env: NodeJS.ProcessEnv) => { try { loadRadiologyConfig(env); return ""; } catch (e) { return (e as Error).message; } };

test("configuration: every problem is listed at once, not only the first", () => {
  assert.equal(loadRadiologyConfig(good()).mode, "production");
  const m = problems({ RM_MODE: "production", KX_ENV: "prod" });
  for (const k of ["DATABASE_URL", "RM_TOKEN_SECRET", "RM_ATTESTATION_SECRET", "RM_IMAGE_SECRET", "RM_SECRETS_KEY", "RM_PUBLIC_BASE_URL", "NODE_ENV"]) assert.match(m, new RegExp(k), `lists ${k}`);
  assert.match(problems({ ...good(), RM_MODE: undefined }), /RM_MODE must be/);
  // staff sign-in: the Passport issuer alone starts (partner API stays closed); partner clients need the issuer; production needs https
  assert.equal(problems(good({ RM_PASSPORT_ISSUER: "https://account.kiorly.example" })), "");
  assert.match(problems(good({ RM_PARTNER_CLIENT_IDS: "kiorly-marketplace-service" })), /RM_PARTNER_CLIENT_IDS needs RM_PASSPORT_ISSUER/);
  assert.match(problems(good({ RM_PASSPORT_ISSUER: "http://account.kiorly.example" })), /must be https/);
  // Kiorly Connect key: unset starts (Connect fails closed at use); set but weak, or the public development key, refuses to start
  assert.equal(problems(good({ INTEGRATION_KEK: "k".repeat(32) })), "");
  assert.match(problems(good({ INTEGRATION_KEK: "short" })), /INTEGRATION_KEK/);
  assert.match(problems(good({ INTEGRATION_KEK: "dev-kek-change-me-dev-kek-change-me!" })), /INTEGRATION_KEK/);
});

test("configuration: weak or malformed production values are refused", () => {
  assert.match(problems(good({ RM_TOKEN_SECRET: "short" })), /RM_TOKEN_SECRET .*32/);
  assert.match(problems(good({ RM_SECRETS_KEY: "not-32-bytes" })), /RM_SECRETS_KEY .*32 bytes/);
  assert.match(problems(good({ RM_PUBLIC_BASE_URL: "http://radiology.example" })), /RM_PUBLIC_BASE_URL .*https/);
  assert.match(problems(good({ RM_DRIVE_MODE: "mock" })), /RM_DRIVE_MODE=mock is refused/);
  assert.match(problems(good({ KIORLY_PASSPORT_MODE: "mock" })), /KIORLY_PASSPORT_MODE=mock is refused/);
  assert.match(problems(good({ RM_PACS_ALLOW_LOOPBACK_HTTP: "true" })), /RM_PACS_ALLOW_LOOPBACK_HTTP/);
  assert.match(problems(good({ RM_PACS_MANAGED_ARCHIVES: "orthanc" })), /RM_PACS_MANAGED_ARCHIVES/);
});

test("configuration: simulated mode is refused on pilot and prod, allowed for local development and kx-test", () => {
  for (const kxEnv of ["pilot", "prod"]) assert.match(problems({ RM_MODE: "simulated", KX_ENV: kxEnv }), new RegExp(`refused in KX_ENV=${kxEnv}`));
  assert.equal(loadRadiologyConfig({ RM_MODE: "simulated", KX_ENV: "test" }).mode, "simulated");
  assert.equal(loadRadiologyConfig({ RM_MODE: "simulated" }).mode, "simulated");
});

// ---------------------------------------------------------------- the provider guard inside the app
let w: World; let S: Site;
before(async () => { w = await createWorld(() => ({ productionMode: true, providerEnvironment: "prod" as const })); S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "rprod" }); });
after(async () => { await w.close(); });
const enable = (...flags: string[]) => w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: ["radiology.enabled", "radiology.marketplace", ...flags], gateEvidence: Object.fromEntries(["radiology.enabled", "radiology.marketplace", ...flags].map((f) => [f, "TEST-GATE"])) }, "enable for test");

test("production providers: a flag that is on with no adapter row refuses to run the simulated fixture (upload refused, nothing stored, PACS query refused)", async () => {
  await enable("radiology.upload_scan", "radiology.provider_pacs");
  const f = await fullFlow(w, S, { hh: "09", until: "acquired" });
  const bytes = dicomLike("PRDG");
  await rejectsCode(w.app.manualUpload(who.tech(S.orgId), f.examId, { bytes, declaredSha256: integrity(bytes) }), "PROVIDER_NOT_CONFIGURED");
  assert.equal((await w.db.system((c) => c.query("select count(*)::int n from study_refs where exam_id=$1", [f.examId]))).rows[0].n, 0, "nothing stored");
  assert.equal((await w.db.system((c) => c.query("select state from exams where id=$1", [f.examId]))).rows[0].state, "ACQUIRED");
  await rejectsCode(w.app.providerPacsStudies(who.tech(S.orgId), f.examId), "PROVIDER_NOT_CONFIGURED");
});

test("production providers: mode simulated cannot be saved; sandbox with an adapter can", async () => {
  await rejectsCode(w.app.providerSettings(who.admin(S.orgId), "malware_scan", { mode: "simulated", adapter: "", settings: {} }), "INVALID_INPUT");
  const r = await w.app.providerSettings(who.admin(S.orgId), "pacs", { mode: "sandbox", adapter: "dicomweb", settings: { baseUrl: "https://pacs.test/dicom-web", bearerToken: "env:PACS_TOKEN" } });
  assert.equal(r.mode, "sandbox");
});

test("outside production the old behaviour is unchanged: no adapter row still means the simulated fixture (local development and kx-test)", async () => {
  const dev = await createWorld(() => ({ providerEnvironment: "staging" as const }));
  try {
    const s = await buildSite(dev, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "rdev" });
    await dev.app.setConfig(who.kiorly(s.orgId), "flags", { enabled: ["radiology.enabled", "radiology.marketplace", "radiology.provider_pacs"], gateEvidence: { "radiology.enabled": "G", "radiology.marketplace": "G", "radiology.provider_pacs": "G" } }, "t");
    const f = await fullFlow(dev, s, { hh: "10", until: "acquired" });
    const r = await dev.app.providerPacsStudies(who.tech(s.orgId), f.examId); assert.equal(r.provenance, "SIMULATED");
  } finally { await dev.close(); }
});

test("the real main.ts: bad production configuration exits before listening and lists every problem", async () => {
  const out = await new Promise<string>((resolve) => {
    const c = spawn(process.execPath, [join(import.meta.dirname, "..", "src", "main.ts")], { env: { PATH: process.env.PATH, NODE_PATH: process.env.NODE_PATH, RM_MODE: "production", KX_ENV: "prod", RM_TOKEN_SECRET: "short" }, stdio: ["ignore", "pipe", "pipe"] });
    let s = ""; c.stdout.on("data", (b) => (s += b)); c.stderr.on("data", (b) => (s += b)); c.on("exit", () => resolve(s));
  });
  assert.doesNotMatch(out, /listening/);
  assert.match(out, /refuses to start/);
  for (const k of ["DATABASE_URL", "RM_TOKEN_SECRET", "RM_SECRETS_KEY", "RM_PUBLIC_BASE_URL"]) assert.match(out, new RegExp(k));
});
