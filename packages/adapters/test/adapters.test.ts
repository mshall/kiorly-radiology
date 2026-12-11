import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { OrthancAdapter, MarketplacePayAdapter, InMemoryInventory } from "../src/index.ts";
import { ingestInstance, integrity, reconcileStudy } from "@kiorly/radiology-domain";

/** In-process fake that mimics the documented Orthanc REST shapes. It proves the adapter's request/response handling, NOT interoperability with a real Orthanc. */
function fakeOrthanc() {
  const stored = new Map<string, Buffer>(); const seen: { auth?: string; path: string }[] = []; let down = false;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = []; req.on("data", (c) => chunks.push(c)); req.on("end", () => {
      seen.push({ auth: req.headers.authorization, path: req.url ?? "" });
      const j = (code: number, o: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
      if (down) return j(503, {});
      if (req.headers.authorization !== "Basic " + Buffer.from("u:p").toString("base64")) return j(401, {});
      const body = Buffer.concat(chunks);
      if (req.url === "/instances") { const k = integrity(body); if (stored.has(k)) return j(200, { Status: "AlreadyStored" }); stored.set(k, body); return j(200, { Status: "Success" }); }
      if (req.url === "/tools/find") {
        const q = JSON.parse(body.toString());
        return j(200, q.Query.AccessionNumber === "ACC1" ? [{ MainDicomTags: { StudyInstanceUID: "1.2.3", AccessionNumber: "ACC1", ModalitiesInStudy: "CR" }, PatientMainDicomTags: { PatientID: "pk1" }, Series: ["s1", "s2"], Statistics: { CountInstances: 4 } }] : []);
      }
      return j(404, {});
    });
  });
  return { server, seen, setDown: (v: boolean) => { down = v; }, stored,
    start: () => new Promise<string>((r) => server.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(server.address() as any).port}`))) };
}

test("orthanc: store, duplicate store, find, reconcile", async () => {
  const f = fakeOrthanc(); const url = await f.start();
  try {
    const a = new OrthancAdapter({ baseUrl: url, username: "u", password: "p" });
    const bytes = Buffer.from("DICM-fake-bytes");
    const meta = { sopInstanceUid: "9.9", seriesInstanceUid: "s1", studyInstanceUid: "1.2.3", accessionNumber: "ACC1" };
    assert.deepEqual(await ingestInstance(a, bytes, meta, integrity(bytes)), { stored: true, duplicate: false });
    assert.deepEqual(await ingestInstance(a, bytes, meta, integrity(bytes)), { stored: false, duplicate: true });
    await assert.rejects(ingestInstance(a, bytes, meta, "0".repeat(64)), /do not match/);
    const found = await a.findStudiesByAccession("ACC1");
    assert.equal(found[0]!.seriesCount, 2); assert.equal(found[0]!.instanceCount, 4);
    assert.equal(reconcileStudy({ accessionNumber: "ACC1", patientKey: "pk1" }, found), "MATCHED");
    assert.equal(reconcileStudy({ accessionNumber: "ACC1", patientKey: "other" }, found), "PATIENT_MISMATCH");
    assert.deepEqual(await a.findStudiesByAccession("NOPE"), []);
  } finally { f.server.close(); }
});

test("orthanc: outage, bad credentials and unsafe config fail closed", async () => {
  const f = fakeOrthanc(); const url = await f.start();
  try {
    const a = new OrthancAdapter({ baseUrl: url, username: "u", password: "p" });
    f.setDown(true);
    await assert.rejects(a.findStudiesByAccession("ACC1"), (e: any) => e.code === "PACS_UNAVAILABLE");
    f.setDown(false);
    const bad = new OrthancAdapter({ baseUrl: url, username: "u", password: "wrong" });
    await assert.rejects(bad.findStudiesByAccession("ACC1"), (e: any) => e.code === "PACS_CONFIG");
    await assert.rejects(a.store({ sopInstanceUid: "x", seriesInstanceUid: "s", studyInstanceUid: "t", accessionNumber: "A", sha256: "h", byteLength: 1 }), (e: any) => e.code === "PACS_CONFIG");
  } finally { f.server.close(); }
  assert.throws(() => new OrthancAdapter({ baseUrl: "http://pacs.example.com", username: "u", password: "p" }), /localhost/);
  assert.throws(() => new OrthancAdapter({ baseUrl: "https://x", username: "", password: "p" }), /required/);
  const down = new OrthancAdapter({ baseUrl: "http://127.0.0.1:1", username: "u", password: "p", timeoutMs: 500 });
  await assert.rejects(down.findStudiesByAccession("A"), (e: any) => e.code === "PACS_UNAVAILABLE");
});

test("pay: idempotency header, live keys refused, outage mapped", async () => {
  const calls: { path: string; key: string; body: any }[] = [];
  const fake = (async (u: any, init: any) => {
    calls.push({ path: new URL(String(u)).pathname, key: init.headers["idempotency-key"], body: JSON.parse(init.body) });
    if (String(u).includes("boom")) return new Response("{}", { status: 502 });
    return new Response(JSON.stringify({ id: "x_" + calls.length }), { status: 200 });
  }) as unknown as typeof fetch;
  const p = new MarketplacePayAdapter({ baseUrl: "https://pay.test", apiKey: "test_key_1", fetch: fake });
  const c = await p.createCharge({ idempotencyKey: "k1", organizationId: "o", bookingId: "b", amountMinor: 5000, currency: "EGP" });
  assert.equal(c.chargeId, "x_1"); assert.equal(calls[0]!.key, "k1"); assert.equal(calls[0]!.body.amountMinor, 5000);
  const r = await p.refund({ idempotencyKey: "k2", chargeId: c.chargeId, amountMinor: 1000 });
  assert.equal(r.refundId, "x_2"); assert.equal(calls[1]!.path, "/v1/charges/x_1/refunds");
  assert.throws(() => new MarketplacePayAdapter({ baseUrl: "https://pay.test", apiKey: "sk_live_abc" }), /live keys/);
  await assert.rejects(p.refund({ idempotencyKey: "k3", chargeId: "boom", amountMinor: 1 }), (e: any) => e.code === "PAY_UNAVAILABLE");
});

test("inventory: stock-out, expiry, idempotent reserve", async () => {
  const inv = new InMemoryInventory(() => "2027-01-10T00:00:00.000Z");
  inv.load("b1", "CONTRAST", 2); inv.load("b1", "OLD", 5, "2027-01-01T00:00:00.000Z");
  assert.equal((await inv.reserve({ idempotencyKey: "a", branchId: "b1", sku: "CONTRAST", quantity: 1 })).reserved, true);
  assert.equal((await inv.reserve({ idempotencyKey: "a", branchId: "b1", sku: "CONTRAST", quantity: 1 })).reserved, true);
  assert.equal(inv.available("b1", "CONTRAST"), 1);
  assert.equal((await inv.reserve({ idempotencyKey: "b", branchId: "b1", sku: "CONTRAST", quantity: 5 })).reason, "OUT_OF_STOCK");
  assert.equal((await inv.reserve({ idempotencyKey: "c", branchId: "b1", sku: "OLD", quantity: 1 })).reason, "EXPIRED");
  await assert.rejects(inv.reserve({ idempotencyKey: "d", branchId: "b1", sku: "CONTRAST", quantity: 0 }));
});
