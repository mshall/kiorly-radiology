// Kiorly Dental production mode (KD_MODE=production), parity with Radiology's RM_MODE=production: configuration validated before anything starts (every problem
// listed), simulated adapters refused in production and on pilot/prod, unconfigured dependencies fail closed and visibly, readiness covers the database and the
// migration level, the real main.ts boots and answers health and ready, and a backup restores with data and audit chain intact.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync, readdirSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { ALL_FLAGS, buildSite, createWorld, iso, ok, who, T0 } from "./helpers.ts";
import type { Site, World } from "./helpers.ts";
import { loadDentalConfig, unconfiguredImaging, unconfiguredNotifier } from "../src/production.ts";
import { verifyAuditChain } from "../src/db.ts";

const ADMIN = process.env.KD_TEST_ADMIN_URL ?? "postgres://postgres:postgres@localhost:5433/postgres";
const good = (o: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({ KD_MODE: "production", NODE_ENV: "production", KX_ENV: "prod", DATABASE_URL: "postgres://u:p@db:5432/dental", KD_TOKEN_SECRET: "s".repeat(40), ...o });

test("configuration: production needs a database, a strong token secret and NODE_ENV=production; every problem is listed at once", () => {
  assert.equal(loadDentalConfig(good()).mode, "production");
  const e = (() => { try { loadDentalConfig({ KD_MODE: "production", KX_ENV: "prod", KD_TOKEN_SECRET: "short" }); } catch (x) { return (x as Error).message; } return ""; })();
  for (const needle of ["DATABASE_URL", "KD_TOKEN_SECRET", "NODE_ENV"]) assert.match(e, new RegExp(needle), `lists ${needle}`);
  assert.throws(() => loadDentalConfig({ ...good(), KD_MODE: undefined }), /KD_MODE must be/);
  assert.throws(() => loadDentalConfig({ ...good(), KD_MODE: "demo" }), /KD_MODE must be/);
});

test("configuration: simulated adapters are refused in production and simulated mode is refused on pilot and prod", () => {
  assert.throws(() => loadDentalConfig(good({ KD_IMAGING_MODE: "simulated" })), /KD_IMAGING_MODE=simulated is refused/);
  assert.throws(() => loadDentalConfig(good({ KD_NOTIFY_MODE: "simulated" })), /KD_NOTIFY_MODE=simulated is refused/);
  for (const kxEnv of ["pilot", "prod"]) assert.throws(() => loadDentalConfig({ KD_MODE: "simulated", KX_ENV: kxEnv }), /refused in KX_ENV/);
  assert.equal(loadDentalConfig({ KD_MODE: "simulated", KX_ENV: "test" }).mode, "simulated", "simulated stays possible for local development and kx-test");
  assert.throws(() => loadDentalConfig(good({ KIOREX_COMMS_URL: "https://hub.example" })), /needs all of/, "a half-configured hub is refused");
  assert.throws(() => loadDentalConfig(good({ KIOREX_COMMS_URL: "http://hub.example", KIOREX_COMMS_PRODUCT_KEY: "k", KX_SECRET_COMMS_PRODUCT: "s".repeat(32) })), /https/);
  assert.throws(() => loadDentalConfig(good({ KD_METRICS_TOKEN: "short" })), /KD_METRICS_TOKEN/);
});

// ---------------------------------------------------------------- production adapters inside the app
let w: World; let S: Site;
before(async () => { w = await createWorld({ imaging: unconfiguredImaging, notifier: unconfiguredNotifier, productionMode: true, providerEnvironment: "prod" } as never); S = await buildSite(w, { label: "dprod", flags: [...ALL_FLAGS, "dental.upload_scan", "dental.messaging"] }); });
after(async () => { await w.close(); });
const rows = async (q: string, a: unknown[] = []) => (await w.db.system((c) => c.query(q, a as any[]))).rows as any[];

test("production imaging: a referral is never claimed as sent; it waits as PENDING_REFERRAL with IMAGING_NOT_CONFIGURED and can be retried", async () => {
  const r = ok(await w.call(who.dentist(S.orgId), "POST", "/v1/imaging-requests", { requestId: "prod-im", patientRef: S.patient, modality: "CBCT", teeth: [46], justification: "implant site planning", route: "RADIOLOGY_REFERRAL" }));
  assert.equal(r.state, "PENDING_REFERRAL"); assert.equal(r.referralRef, null); assert.match(r.lastError, /no imaging referral route is configured/);
  assert.equal(ok(await w.call(who.dentist(S.orgId), "POST", "/v1/imaging-requests/prod-im/retry", {})).state, "PENDING_REFERRAL");
});

test("production messaging: the legacy notifier never sends; a due reminder is retried and then FAILED, never SENT", async () => {
  const fd = { ...who.dentist(S.orgId), permissions: [...who.dentist(S.orgId).permissions, "dental.front_desk"] };
  ok(await w.call(fd, "POST", "/v1/patients", { patientRef: "prod-pt", dob: "1990-01-01", profile: { fullName: "Synthetic Person", locale: "en", messagingOptIn: true, allergies: [], conditions: [], medications: [] } }));
  ok(await w.call(fd, "POST", "/v1/appointments", { chairId: S.chair, dentistId: "dr-prod", reason: "check-up", appointmentId: "prod-a1", patientRef: "prod-pt", start: iso("10"), end: iso("10", "30") }));
  for (let i = 0; i < 6; i++) { w.clock.t = Date.parse(iso("10")) - 23 * 3_600_000 + i * 40 * 60_000; ok(await w.call(who.admin(S.orgId), "POST", "/v1/reminders/run", {})); }
  w.clock.t = Date.parse(T0);
  const rem = await rows("select state, reason from reminders where org_id=$1 and patient_ref='prod-pt'", [S.orgId]);
  assert.ok(rem.length >= 1); for (const r of rem) assert.notEqual(r.state, "SENT", JSON.stringify(rem));
  assert.ok(rem.some((r) => r.state === "FAILED" && /no message channel is configured/.test(r.reason ?? "")), JSON.stringify(rem));
});

test("production providers: a simulated adapter cannot be configured, and a flag that is on without a real adapter fails closed (never the fixture)", async () => {
  const set = await w.call(who.admin(S.orgId), "PUT", "/v1/providers/malware_scan", { mode: "simulated", adapter: "", settings: {} });
  assert.equal(set.status, 400); assert.match(set.body.message, /simulated is refused in production/);
  const up = await w.call(who.dentist(S.orgId), "POST", "/v1/attachments", { attachmentId: "prod-f1", patientRef: S.patient, kind: "XRAY_IMAGE", filename: "bitewing.png", dataBase64: "iVBORw0KGgo=" });
  assert.notEqual(up.status, 200, "no scan ran, so nothing is stored"); assert.match(JSON.stringify(up.body), /PROVIDER_NOT_CONFIGURED|UPLOAD_NOT_VERIFIED_CLEAN/);
  assert.equal((await rows("select count(*)::int n from attachments where org_id=$1 and id='prod-f1'", [S.orgId]))[0].n, 0);
});

test("readiness: ready only when the database answers and every migration shipped is applied", async () => {
  assert.deepEqual(await w.db.readiness(), { ready: true, pending: 0 });
  const dir = mkdtempSync(join(tmpdir(), "kdmig-")); const src = join(import.meta.dirname, "..", "migrations");
  try {
    for (const f of readdirSync(src)) copyFileSync(join(src, f), join(dir, f));
    writeFileSync(join(dir, "999_future.sql"), "select 1;");
    assert.deepEqual(await w.db.readiness(dir), { ready: false, pending: 1 }, "an image newer than its database is not ready");
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.equal((await w.call(undefined as never, "GET", "/readyz")).status, 200);
});

test("backup and restore: dump the database, restore it elsewhere; clinical rows and the audit chain survive", async (t) => {
  const bin = "/Users/postgres/bin"; if (!existsSync(`${bin}/pg_dump`)) return t.skip("pg_dump not available");
  ok(await w.call(who.dentist(S.orgId), "POST", "/v1/exams", { examId: "bak-ex", patientRef: S.patient, dentition: "PERMANENT" }));
  const dir = mkdtempSync(join(tmpdir(), "kdbak-")); const file = join(dir, "dump.sql");
  const src = (await w.db.pool.query("select current_database() d")).rows[0].d as string; const dst = `${src}_restored`;
  try {
    execFileSync(`${bin}/pg_dump`, ["--format=plain", "--no-owner", "-f", file, ADMIN.replace(/\/[^/]*$/, `/${src}`)]);
    const a = new pg.Client({ connectionString: ADMIN }); await a.connect(); await a.query(`create database ${dst}`); await a.end();
    execFileSync(`${bin}/psql`, ["-q", "-v", "ON_ERROR_STOP=1", "-f", file, ADMIN.replace(/\/[^/]*$/, `/${dst}`)], { stdio: "pipe" });
    const r = new pg.Client({ connectionString: ADMIN.replace(/\/[^/]*$/, `/${dst}`) }); await r.connect();
    try {
      assert.equal((await r.query("select count(*)::int n from exams where org_id=$1 and id='bak-ex'", [S.orgId])).rows[0].n, 1);
      const live = (await rows("select count(*)::int n from audit_log where org_id=$1", [S.orgId]))[0].n;
      assert.equal((await r.query("select count(*)::int n from audit_log where org_id=$1", [S.orgId])).rows[0].n, live);
      await r.query("begin"); assert.equal(await verifyAuditChain(r as never, S.orgId), true, "the restored chain verifies"); await r.query("rollback");
    } finally { await r.end(); }
  } finally { rmSync(dir, { recursive: true, force: true }); const a = new pg.Client({ connectionString: ADMIN }); await a.connect(); await a.query(`drop database if exists ${dst} with (force)`); await a.end(); }
});

// ---------------------------------------------------------------- the real entry point
function boot(env: NodeJS.ProcessEnv, port: number): Promise<{ code: number | null; out: string; kill: () => void; up: Promise<boolean> }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(import.meta.dirname, "..", "src", "main.ts")], { env: { PATH: process.env.PATH, NODE_PATH: process.env.NODE_PATH, PORT: String(port), ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = ""; child.stdout.on("data", (b) => (out += b)); child.stderr.on("data", (b) => (out += b));
    const up = new Promise<boolean>((r) => { const t = setInterval(() => { if (/listening/.test(out)) { clearInterval(t); r(true); } }, 50); child.on("exit", () => { clearInterval(t); r(false); }); });
    const res = { code: null as number | null, get out() { return out; }, kill: () => child.kill("SIGTERM"), up };
    child.on("exit", (c) => { res.code = c; }); resolve(res as never);
  });
}

test("the real main.ts: bad production configuration exits before listening with the problems listed; simulated is refused on prod", async () => {
  const bad = await boot({ KD_MODE: "production", NODE_ENV: "production", KX_ENV: "prod", KD_TOKEN_SECRET: "short" }, 0);
  assert.equal(await bad.up, false); assert.match(bad.out, /refuses to start/); assert.match(bad.out, /DATABASE_URL/); assert.match(bad.out, /KD_TOKEN_SECRET/);
  const sim = await boot({ KD_MODE: "simulated", KX_ENV: "prod", DATABASE_URL: "postgres://x@127.0.0.1:1/x" }, 0);
  assert.equal(await sim.up, false); assert.match(sim.out, /refused in KX_ENV=prod/);
});

test("the real main.ts in production: migrates a fresh database, answers /healthz and /readyz, says it runs in production", async () => {
  const name = `kd_boot_${process.pid}_${Math.floor(Math.random() * 1e6)}`;
  const a = new pg.Client({ connectionString: ADMIN }); await a.connect(); await a.query(`create database ${name}`); await a.end();
  const port = 47000 + Math.floor(Math.random() * 2000);
  const p = await boot({ KD_MODE: "production", NODE_ENV: "production", KX_ENV: "test", DATABASE_URL: ADMIN.replace(/\/[^/]*$/, `/${name}`), KD_TOKEN_SECRET: "b".repeat(40), KD_COMMS_PURGE: "off" }, port);
  try {
    assert.equal(await p.up, true, p.out); assert.match(p.out, /listening \(production\)/);
    for (const path of ["/healthz", "/readyz"]) { const r = await fetch(`http://127.0.0.1:${port}${path}`); assert.equal(r.status, 200, path); }
    const dev = await fetch(`http://127.0.0.1:${port}/v1/auth/dev-login`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.notEqual(dev.status, 200, "development sign-in is off in production");
  } finally { p.kill(); await new Promise((r) => setTimeout(r, 300)); const b = new pg.Client({ connectionString: ADMIN }); await b.connect(); await b.query(`drop database if exists ${name} with (force)`); await b.end(); }
  void mkdirSync;
});
