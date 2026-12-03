// Kiorly Pay WS5 JOINT RUN (opt-in, Dental): this Dental API against a running kiorex-platform product API (KX_PAY_ORCHESTRATION=true, SIMULATED synthetic
// provider, pay-core's fixtures). Skipped unless JOINT_DIR is set. This side writes dental-url and dental-org; the platform side registers a STANDALONE (model A)
// merchant for the practice and a product callback to this API, writes platform-url, plays the patient (confirms each pay link's intent and captures it with a
// signed synthetic webhook) and delivers its signed product callbacks here. Synthetic data only; no real provider, account or credential.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { signControlPlaneRequest, verifyWebhook } from "@kiorex/contracts";
import { createPayClient } from "@kiorex/pay-contract/client";
import type { World, Site } from "./helpers.ts";
import { ALL_FLAGS, STER_POLICY, buildSite, createWorld, giveConsent, ok, who } from "./helpers.ts";

const DIR = process.env.JOINT_DIR;
const CB = "kp_joint_dental_cb_secret_0123456789ab";
const wait = async (f: string, ms = 180_000) => { const end = Date.now() + ms; while (!existsSync(`${DIR}/${f}`)) { if (Date.now() > end) throw new Error(`timeout waiting for ${f}`); await new Promise((r) => setTimeout(r, 200)); } return readFileSync(`${DIR}/${f}`, "utf8").trim(); };
const until = async <T>(fn: () => Promise<T>, okv: (v: T) => boolean, what: string, ms = 30_000): Promise<T> => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (okv(v)) return v; if (Date.now() > end) throw new Error(`timeout: ${what} (last ${JSON.stringify(v)})`); await new Promise((r) => setTimeout(r, 250)); } };

let w: World; let S: Site; let real: ReturnType<typeof createPayClient> | undefined;
const report: Record<string, unknown> = {};
const lateClient = new Proxy({}, { get: (_t, k) => (...a: unknown[]) => (real as any)[k](...a) });
const bill = (o: string) => ({ ...who.viewer(o), permissions: ["dental.view", "dental.billing.view", "dental.billing.manage"] });
const rows = async (q: string, a: unknown[] = []) => (await w.db.system((c) => c.query(q, a as never[]))).rows as any[];
const psp = async (model: string) => { const r = await rows("select coalesce(sum(case when debit_account=$2 then amount_minor else 0 end),0)::bigint d, coalesce(sum(case when credit_account=$2 then amount_minor else 0 end),0)::bigint c from ledger_entries where org_id=$1", [S.orgId, `PSP:${model}`]); return Number(r[0].d) - Number(r[0].c); };
let inv = 0;
/** An issued invoice for an accepted treatment plan (exam 300.00, composite filling 800.00). */
async function invoice(): Promise<{ id: string; total: number }> {
  const n = ++inv, dr = who.dentist(S.orgId), b = bill(S.orgId);
  ok(await w.call(dr, "POST", "/v1/plans", { planId: `pl-j${n}`, patientRef: "p-kpj", items: [{ id: "i1", procedureCode: "KD-EXAM", phase: 1 }, { id: "i2", procedureCode: "KD-FILL-COMP", phase: 2, tooth: 16, surfaces: ["O"], dependsOn: ["i1"] }] }));
  ok(await w.call(dr, "POST", `/v1/plans/pl-j${n}/present`, {})); await giveConsent(w, S.orgId, "p-kpj", `c-kpj-${n}`); ok(await w.call(dr, "POST", `/v1/plans/pl-j${n}/accept`, { by: "PATIENT", consentRef: `c-kpj-${n}` }));
  ok(await w.call(b, "POST", "/v1/invoices", { invoiceId: `inv-kpj-${n}`, patientRef: "p-kpj", planId: `pl-j${n}`, itemIds: ["i1", "i2"] })); const iss = ok(await w.call(b, "POST", `/v1/invoices/inv-kpj-${n}/issue`, {}));
  return { id: `inv-kpj-${n}`, total: iss.totalMinor };
}
const invState = async (id: string) => ok(await w.call(bill(S.orgId), "GET", `/v1/invoices/${id}`));

test.describe("Kiorly Pay WS5 joint run: Dental against the real product API", { skip: !DIR }, () => {
  before(async () => {
    w = await createWorld({ payClient: lateClient, payCallbackSecrets: [CB], payVerify: verifyWebhook } as never);
    S = await buildSite(w, { label: "dkpj", flags: [...ALL_FLAGS] });
    const fd = { ...who.viewer(S.orgId), permissions: ["dental.view", "dental.front_desk"] }, adm = who.admin(S.orgId);
    ok(await w.call(fd, "POST", "/v1/patients", { patientRef: "p-kpj", dob: "1988-04-04", profile: { fullName: "Synthetic Joint Patient", phone: "+201000000019", locale: "en", messagingOptIn: false, allergies: [], conditions: [], medications: [] } }));
    ok(await w.call(adm, "PUT", "/v1/config/fee-schedule", { currency: "EGP", pricesMinor: { "KD-EXAM": 30000, "KD-FILL-COMP": 80000 } }));
    ok(await w.call(adm, "PUT", "/v1/config/dental/ORGANIZATION", { reason: "joint run", value: { sterilization: STER_POLICY, chairTurnoverMinutes: 15 } }));
    await w.db.system((c) => c.query("insert into flag_state(org_id,key,enabled,updated_by,gate_evidence) values($1,'dental.kiorly_pay',true,'joint run','JOINT-RUN-TEST-GATE') on conflict (org_id,key) do update set enabled=true", [S.orgId]));
    ok(await w.call(who.kiorly(S.orgId), "PUT", `/v1/platform/orgs/${S.orgId}/kiorly-pay`, { standaloneMerchantId: "m_dental_joint", currency: "EGP", country: "EG", reason: "joint run: model A only" }));
    writeFileSync(`${DIR}/dental-url`, w.base); writeFileSync(`${DIR}/dental-org`, S.orgId);
    real = createPayClient({ baseUrl: await wait("platform-url"), productKey: "ff_kiorly-dental_dev", productSecret: "ff_dev_secret_change_me", signer: signControlPlaneRequest as never });
  });
  after(async () => { if (DIR) { writeFileSync(`${DIR}/dental-report.json`, JSON.stringify(report, null, 1)); writeFileSync(`${DIR}/dental-done`, "1"); } await w?.close(); });

  test("full payment: a treatment-plan invoice paid through a Kiorly Pay link, closed only by the signed callback, posted once to model A", async () => {
    const i = await invoice(); const b = bill(S.orgId); const before = await psp("STANDALONE");
    const r = ok(await w.call(b, "POST", `/v1/invoices/${i.id}/online-payments`, {})); assert.equal(r.model, "STANDALONE"); assert.equal(r.purpose, "FULL"); assert.match(r.intentId, /^pay_/);
    await until(() => invState(i.id), (s: any) => s.balanceMinor === 0, "invoice paid by callback");
    const st = await invState(i.id); assert.equal(st.invoice.receipts.at(-1).method, "KIORLY_PAY"); assert.equal(await psp("STANDALONE") - before, i.total); assert.equal(await psp("MARKETPLACE"), 0);
    report.full = { invoice: i.id, total: i.total, intent: r.intentId };
    // refund part of it: requested here, booked only on the refund's own signed callback, as a KIORLY_PAY refund mirroring the capture
    const q = ok(await w.call(b, "POST", `/v1/invoices/${i.id}/online-payments/${r.intentId}/refunds`, { amountMinor: 30000, reason: "joint run: exam not done" }));
    await until(() => invState(i.id), (s: any) => s.paidMinor === i.total - 30000, "refund booked by callback");
    assert.equal(await psp("STANDALONE") - before, i.total - 30000);
    const rr = (await rows("select mirrors_key, credit_account from ledger_entries where org_id=$1 and source_id=$2 and kind='REFUND' order by id desc limit 1", [S.orgId, i.id]))[0];
    assert.equal(rr.credit_account, "PSP:STANDALONE"); assert.ok(rr.mirrors_key);
    report.refund = { refundId: q.refundId, amountMinor: 30000 };
  });

  test("partial payment then the remaining instalment: each is its own intent; the invoice closes when the last is captured", async () => {
    const i = await invoice(); const b = bill(S.orgId);
    const first = ok(await w.call(b, "POST", `/v1/invoices/${i.id}/online-payments`, { amountMinor: 40000 })); assert.equal(first.purpose, "PARTIAL");
    await until(() => invState(i.id), (s: any) => s.balanceMinor === i.total - 40000, "first instalment captured");
    const second = ok(await w.call(b, "POST", `/v1/invoices/${i.id}/online-payments`, { amountMinor: 30000 })); assert.equal(second.purpose, "PARTIAL");
    await until(() => invState(i.id), (s: any) => s.balanceMinor === i.total - 70000, "second instalment captured");
    const last = ok(await w.call(b, "POST", `/v1/invoices/${i.id}/online-payments`, {})); assert.equal(last.amountMinor, i.total - 70000);
    await until(() => invState(i.id), (s: any) => s.balanceMinor === 0, "last instalment captured");
    assert.equal((await w.call(b, "POST", `/v1/invoices/${i.id}/online-payments`, {})).body.code, "NOTHING_DUE");
    const n = (await rows("select count(*)::int n from pay_callback_events where org_id=$1", [S.orgId]))[0].n;
    report.instalments = { invoice: i.id, total: i.total, intents: [first.intentId, second.intentId, last.intentId], callbacksReceived: n };
  });
});
