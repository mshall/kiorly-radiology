// Kiorly Pay WS5 JOINT RUN (opt-in, Radiology): this Radiology API against a running kiorly-marketplace product API (KX_PAY_ORCHESTRATION=true, SIMULATED synthetic
// provider, pay-core's fixtures). Skipped unless JOINT_DIR is set. This side writes rad-url and rad-org; the platform side registers a STANDALONE (model A) merchant
// for the organisation and a product callback to this API, writes platform-url, plays the patient (confirms each pay link's intent and captures it with a signed
// synthetic webhook) and delivers its signed product callbacks here. Model B (bookings through Kiorly) stays refused locally (FD-R05): no marketplace merchant exists.
// Synthetic data only; no real provider, account or credential.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { signControlPlaneRequest, verifyWebhook } from "@kiorly/contracts";
import { createPayClient } from "@kiorly/pay-contract/client";
import { buildSite, createWorld, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { buildServer } from "../src/http.ts";

const DIR = process.env.JOINT_DIR;
const CB = "kp_joint_rad_cb_secret_0123456789abcd";
const wait = async (f: string, ms = 180_000) => { const end = Date.now() + ms; while (!existsSync(`${DIR}/${f}`)) { if (Date.now() > end) throw new Error(`timeout waiting for ${f}`); await new Promise((r) => setTimeout(r, 200)); } return readFileSync(`${DIR}/${f}`, "utf8").trim(); };
const until = async <T>(fn: () => Promise<T>, ok: (v: T) => boolean, what: string, ms = 30_000): Promise<T> => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`timeout: ${what} (last ${JSON.stringify(v)})`); await new Promise((r) => setTimeout(r, 250)); } };

let w: World; let base = ""; let srv: ReturnType<typeof buildServer>; let S: Site; let real: ReturnType<typeof createPayClient> | undefined;
const report: Record<string, unknown> = {};
// the platform URL is known only after this side has announced itself, so the client is bound late
const lateClient = new Proxy({}, { get: (_t, k) => (...a: unknown[]) => (real as any)[k](...a) });
const call = async (p: unknown, method: string, path: string, body?: unknown) => { const r = await fetch(base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${w.tokens.sign(p as never, 600)}` }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const sql = async (q: string, a: unknown[] = []) => (await w.db.system((c) => c.query(q, a as never[]))).rows as any[];
const FLAGS = ["radiology.enabled", "radiology.marketplace", "radiology.kiorly_pay"];
const daySlot = (k: number) => { const s = new Date(Date.UTC(2027, 0, 11 + Math.floor(k / 8), 8 + (k % 8), 0)); return { start: s.toISOString(), end: new Date(s.getTime() + 30 * 60000).toISOString() }; };
let n = 0; const booking = async (channel: "DIRECT" | "KIORLY" = "DIRECT") => {
  const b = await w.app.createBooking(who.reception(S.orgId), { serviceId: S.usService, patientKey: S.patientKey, equipmentId: S.us, ...daySlot(n++) });
  if (channel === "KIORLY") await sql("update bookings set channel='KIORLY' where id=$1", [b.bookingId]);
  return { id: b.bookingId as string, amount: Number((await sql("select amount_minor from payments where booking_id=$1", [b.bookingId]))[0].amount_minor) };
};
const payment = async (id: string) => (await sql("select state, paid_minor::int paid, refunded_minor::int refunded from payments where booking_id=$1", [id]))[0] as { state: string; paid: number; refunded: number };
const psp = async (model: string) => { const r = await sql("select coalesce(sum(case when debit_account=$2 then amount_minor else 0 end),0)::bigint d, coalesce(sum(case when credit_account=$2 then amount_minor else 0 end),0)::bigint c from ledger_entries where org_id=$1", [S.orgId, `PSP:${model}`]); return Number(r[0].d) - Number(r[0].c); };

test.describe("Kiorly Pay WS5 joint run: Radiology against the real product API", { skip: !DIR }, () => {
  before(async () => {
    w = await createWorld(() => ({ payClient: lateClient as never, payCallbackSecrets: [CB], payVerify: verifyWebhook }));
    srv = buildServer(w.app, w.tokens); await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r())); base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "kpjoint" });
    await w.app.setConfig(who.kiorly(S.orgId), "walk_in_modalities", ["US"], "walk-in policy for the joint run");
    await w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: FLAGS, gateEvidence: Object.fromEntries(FLAGS.map((f) => [f, "JOINT-RUN-TEST-GATE"])) }, "joint run");
    await w.app.setConfig(who.kiorly(S.orgId), "kiorly_pay", { standaloneMerchantId: "m_rad_joint", currency: "EGP", country: "EG" }, "joint run: model A only");
    writeFileSync(`${DIR}/rad-url`, base); writeFileSync(`${DIR}/rad-org`, S.orgId);
    real = createPayClient({ baseUrl: await wait("platform-url"), productKey: "ff_kiorly-radiology_dev", productSecret: "ff_dev_secret_change_me", signer: signControlPlaneRequest as never });
  });
  after(async () => { if (DIR) { writeFileSync(`${DIR}/rad-report.json`, JSON.stringify(report, null, 1)); writeFileSync(`${DIR}/rad-done`, "1"); } srv?.close(); await w?.close(); });

  test("deposit then the rest: pay links from Kiorly Pay, the booking moves only on the platform's signed callbacks, posted once to model A", async () => {
    const b = await booking(); const rc = who.reception(S.orgId);
    const d = await call(rc, "POST", `/v1/bookings/${b.id}/online-payments`, { purpose: "DEPOSIT" }); assert.equal(d.status, 200, JSON.stringify(d.body));
    assert.equal(d.body.model, "STANDALONE"); assert.match(d.body.intentId, /^pay_/); assert.match(d.body.payUrl, /^https?:\/\//);
    assert.equal((await payment(b.id)).state, "UNPAID", "a pay link is not a payment");
    await until(() => payment(b.id), (p) => p.state === "DEPOSIT_PAID", "deposit captured by callback");
    assert.equal((await payment(b.id)).paid, Math.floor(b.amount / 2)); assert.equal(await psp("STANDALONE"), Math.floor(b.amount / 2));
    const f = await call(rc, "POST", `/v1/bookings/${b.id}/online-payments`, { purpose: "FULL" }); assert.equal(f.status, 200, JSON.stringify(f.body));
    await until(() => payment(b.id), (p) => p.state === "PAID", "rest captured by callback");
    assert.equal((await payment(b.id)).paid, b.amount); assert.equal(await psp("STANDALONE"), b.amount); assert.equal(await psp("MARKETPLACE"), 0);
    report.deposit = { booking: b.id, amount: b.amount, depositIntent: d.body.intentId, restIntent: f.body.intentId };
    // refund part of the deposit: requested here, booked only on the refund's own signed callback, mirroring the capture
    const fin = { ...who.admin(S.orgId), permissions: [...who.admin(S.orgId).permissions, "radiology.finance.view"] };
    const q = await call(fin, "POST", `/v1/bookings/${b.id}/online-payments/${d.body.intentId}/refunds`, { amountMinor: 1000, reason: "joint run partial refund" }); assert.equal(q.status, 200, JSON.stringify(q.body));
    await until(() => payment(b.id), (p) => p.state === "PARTIALLY_REFUNDED", "refund booked by callback");
    assert.equal((await payment(b.id)).refunded, 1000); assert.equal(await psp("STANDALONE"), b.amount - 1000);
    const m = (await sql("select mirrors_key from ledger_entries where posting_key=$1", [`online-refund:${q.body.refundId}`]))[0]; assert.match(m.mirrors_key, new RegExp(`^online:${d.body.intentId}:captured:`));
    const ev = await sql("select count(*)::int n from pay_callback_events where org_id=$1", [S.orgId]); assert.ok(ev[0].n >= 3, "signed callbacks received");
    report.refund = { refundId: q.body.refundId, amountMinor: 1000, callbacksReceived: ev[0].n };
  });

  test("model B stays off (FD-R05): a booking that came through Kiorly marketplace is refused before anything reaches Kiorly Pay", async () => {
    const b = await booking("KIORLY");
    const r = await call(who.reception(S.orgId), "POST", `/v1/bookings/${b.id}/online-payments`, { purpose: "DEPOSIT" });
    assert.equal(r.status, 409); assert.equal(r.body.error, "MARKETPLACE_PAYMENT_NOT_ENABLED");
    assert.equal((await sql("select count(*)::int n from online_payments where subject_type='radiology_booking' and subject_id=$1", [b.id]))[0].n, 0);
    report.modelB = r.body.error;
  });
});
