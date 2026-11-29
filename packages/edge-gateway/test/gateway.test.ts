import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { EncryptedQueue, Gateway, GatewayError } from "../src/index.ts";

const setup = () => { const dir = mkdtempSync(join(tmpdir(), "gw-")); const key = randomBytes(32); return { dir, file: join(dir, "q.log"), key, done: () => rmSync(dir, { recursive: true, force: true }) }; };
const mkGw = (file: string, key: Buffer, clock: { t: number }, sent: string[], failing: { v: boolean }) => {
  const queue = new EncryptedQueue(file, key);
  const gw = new Gateway({ queue, now: () => clock.t, send: async (e) => { if (failing.v) throw new Error("cloud unreachable"); sent.push(e.id); } });
  gw.registerCompat({ connector: "dicom", model: "SIM-CT", operations: ["C-STORE"], status: "SIMULATED", evidenceRef: null });
  gw.registerDevice("dev1", "dicom", "SIM-CT"); return { gw, queue };
};

test("encrypted at rest, survives restart, wrong key and tampering are detected", () => {
  const s = setup();
  try {
    const clock = { t: 1_000 }; const sent: string[] = [];
    const { gw } = mkGw(s.file, s.key, clock, sent, { v: false });
    assert.equal(gw.receive("dev1", "m1", "PATIENT-SYNTHETIC-1234"), true);
    assert.ok(!readFileSync(s.file, "utf8").includes("PATIENT-SYNTHETIC"), "plaintext never on disk");
    const again = mkGw(s.file, s.key, clock, sent, { v: false }); // simulated restart
    assert.equal(again.queue.stats().pending, 1);
    assert.throws(() => new EncryptedQueue(s.file, randomBytes(32)), /unable to authenticate|Unsupported state/i);
    appendFileSync(s.file, "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n");
    assert.throws(() => new EncryptedQueue(s.file, s.key));
    assert.throws(() => new EncryptedQueue(s.file, Buffer.alloc(16)), /32 bytes/);
  } finally { s.done(); }
});

test("duplicate transmission prevention: same id or same content from the same device is accepted once, also after restart", () => {
  const s = setup();
  try {
    const clock = { t: 1_000 }; const { gw } = mkGw(s.file, s.key, clock, [], { v: false });
    assert.equal(gw.receive("dev1", "a", "IMG-1"), true);
    assert.equal(gw.receive("dev1", "a", "IMG-OTHER"), false);
    assert.equal(gw.receive("dev1", "b", "IMG-1"), false);
    const r = mkGw(s.file, s.key, clock, [], { v: false });
    assert.equal(r.gw.receive("dev1", "c", "IMG-1"), false);
    assert.equal(r.queue.stats().pending, 1);
  } finally { s.done(); }
});

test("network interruption: backoff, ordered recovery, no loss, no resend after ack, restart mid-outage", async () => {
  const s = setup();
  try {
    const clock = { t: 0 }; const sent: string[] = []; const failing = { v: true };
    let { gw, queue } = mkGw(s.file, s.key, clock, sent, failing);
    for (const [i, id] of ["m1", "m2", "m3"].entries()) { clock.t = 1000 * (i + 1); gw.receive("dev1", id, `IMG-${id}`); }
    assert.deepEqual(await gw.flush(), { sent: 0, failed: 1 });
    assert.equal(sent.length, 0);
    clock.t += 1_000; // cloud returns while m1 is still backing off: later messages of the same device must not overtake it
    failing.v = false; assert.deepEqual(await gw.flush(), { sent: 0, failed: 0 }); assert.equal(sent.length, 0); failing.v = true;
    // restart during the outage, then the network returns after the backoff
    ({ gw, queue } = mkGw(s.file, s.key, clock, sent, failing)); failing.v = false; clock.t += 5_000;
    assert.deepEqual(await gw.flush(), { sent: 3, failed: 0 });
    assert.deepEqual(sent, ["m1", "m2", "m3"], "order preserved");
    clock.t += 60_000; assert.deepEqual(await gw.flush(), { sent: 0, failed: 0 }); assert.equal(queue.stats().acked, 3);
    assert.equal(gw.health().lastFlushError, null);
  } finally { s.done(); }
});

test("poison message is dead-lettered after repeated failures and does not block the queue forever", async () => {
  const s = setup();
  try {
    const clock = { t: 0 }; const failing = { v: true }; const { gw, queue } = mkGw(s.file, s.key, clock, [], failing);
    gw.receive("dev1", "bad", "X");
    for (let i = 0; i < 10; i++) { clock.t += 1_000_000; await gw.flush(); }
    assert.equal(queue.stats().dead, 1); assert.equal(queue.stats().pending, 0);
  } finally { s.done(); }
});

test("reconciliation finds messages the cloud lost and re-queues them", async () => {
  const s = setup();
  try {
    const clock = { t: 0 }; const sent: string[] = []; const { gw, queue } = mkGw(s.file, s.key, clock, sent, { v: false });
    gw.receive("dev1", "r1", "A"); gw.receive("dev1", "r2", "B"); await gw.flush();
    const rec = queue.reconcile(new Set(["r1", "stranger"]));
    assert.deepEqual(rec, { missingInCloud: ["r2"], unknownToGateway: ["stranger"] });
    queue.requeue(rec.missingInCloud); await gw.flush(); assert.deepEqual(sent, ["r1", "r2", "r2"]);
  } finally { s.done(); }
});

test("never controls devices: control-like or unknown remote config is refused; only allow-listed connector settings change", () => {
  const s = setup();
  try {
    const { gw } = mkGw(s.file, s.key, { t: 0 }, [], { v: false });
    for (const k of ["startScan", "device_reboot", "firmware", "calibrate", "exposureMs"]) assert.throws(() => gw.applyRemoteConfig({ [k]: 1 }), GatewayError);
    gw.applyRemoteConfig({ batchSize: 5, logLevel: "debug" });
    assert.equal(gw.health().listensForInbound, false);
  } finally { s.done(); }
});

test("compatibility matrix is honest: unknown models and unregistered devices are refused; hardware validation needs evidence", () => {
  const s = setup();
  try {
    const { gw } = mkGw(s.file, s.key, { t: 0 }, [], { v: false });
    assert.throws(() => gw.registerDevice("d2", "dicom", "REAL-MRI-9000"), /compatibility matrix/);
    assert.throws(() => gw.receive("ghost", "m", "x"), /ghost/);
    assert.throws(() => gw.registerCompat({ connector: "dicom", model: "X", operations: ["C-STORE"], status: "HARDWARE_VALIDATED", evidenceRef: null }), /evidence/);
    assert.throws(() => gw.registerCompat({ connector: "dicom", model: "Y", operations: [], status: "SIMULATED", evidenceRef: null }), /operations/);
    assert.equal(gw.registerDevice("d3", "dicom", "SIM-CT").status, "SIMULATED");
    assert.ok(!gw.compat.some((c) => c.status === "HARDWARE_VALIDATED"));
  } finally { s.done(); }
});
