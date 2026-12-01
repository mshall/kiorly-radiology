// E47 / E34 on the shared provider layer (Dental): OFF by default and the old paths unchanged, settings and secrets, fail-closed attachment scanning, claims that only a sandbox or live payer answer can move. No real provider is contacted.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { providers } from "@kiorex/engines";
import { ALL_FLAGS, buildSite, createWorld, ok, who } from "./helpers.ts";
import type { Site, World } from "./helpers.ts";

let w: World; let S: Site; let T: Site; let current = new providers.FixtureTransport([]); let stream: providers.StreamTransport = async () => { throw new Error("no stream"); }; let n = 0;
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001", "hex").toString("base64");
const rows = async (sql: string, a: unknown[] = []) => (await w.db.system((c) => c.query(sql, a))).rows;
const biller = (org: string) => ({ ...who.viewer(org), userId: "bill-1", permissions: ["dental.view", "dental.billing.view", "dental.billing.manage", "dental.front_desk"] });
const upload = (s: Site, data = PNG) => w.call(who.dentist(s.orgId), "POST", "/v1/attachments", { attachmentId: `f${++n}`, patientRef: s.patient, kind: "XRAY_IMAGE", filename: "bitewing.png", dataBase64: data });
const setP = (s: Site, family: string, mode: string, adapter = "", settings: Record<string, string> = {}) => w.call(who.admin(s.orgId), "PUT", `/v1/providers/${family}`, { mode, adapter, settings });
before(async () => {
  w = await createWorld({ providerEnvironment: "staging", providerHttp: (r: providers.HttpRequest) => current.transport(r), providerStream: (r: providers.StreamRequest) => stream(r), providerSecrets: { PAYER_SECRET: "payer-secret" } });
  S = await buildSite(w, { label: "dpv", flags: [...ALL_FLAGS, "dental.upload_scan", "dental.provider_insurance"] }); T = await buildSite(w, { label: "dpvt", flags: [...ALL_FLAGS, "dental.upload_scan", "dental.provider_insurance"] });
});
after(async () => { await w.close(); });

test("OFF by default: provider routes are FEATURE_DISABLED and attachment upload is exactly as before (no scan, no provider audit)", async () => {
  const off = await buildSite(w, { label: "dpvoff" }); const b = biller(off.orgId);
  assert.equal((await w.call(b, "POST", `/v1/patients/${off.patient}/coverage/payer-1/eligibility`, {})).body.code, "COVERAGE_REQUIRED", "the coverage check comes first");
  ok(await w.call(b, "PUT", "/v1/payers/payer-1", { name: "Insurer" })); ok(await w.call(b, "PUT", `/v1/patients/${off.patient}/coverage`, { payerId: "payer-1", memberId: "M-100" }));
  assert.equal((await w.call(b, "POST", `/v1/patients/${off.patient}/coverage/payer-1/eligibility`, {})).body.code, "FEATURE_DISABLED");
  ok(await upload(off)); assert.equal((await rows("select count(*)::int n from provider_audit where org_id=$1", [off.orgId]))[0].n, 0); assert.equal((await rows("select count(*)::int n from upload_scans where org_id=$1", [off.orgId]))[0].n, 0);
});

test("settings: admin only, secrets only as env references, unknown families and modes refused, per clinic", async () => {
  assert.equal((await w.call(who.dentist(S.orgId), "PUT", "/v1/providers/insurance", { mode: "simulated" })).status, 403);
  assert.equal((await setP(S, "insurance", "sandbox", "fhir_r4", { baseUrl: "https://payer.test/fhir", tokenUrl: "https://payer.test/token", clientId: "k", clientSecret: "pasted" })).status, 400);
  assert.equal((await setP(S, "maps", "simulated")).status, 400); assert.equal((await setP(S, "insurance", "warp")).status, 400); assert.equal((await setP(S, "insurance", "sandbox", "")).status, 400);
  ok(await setP(S, "insurance", "sandbox", "fhir_r4", { baseUrl: "https://payer.test/fhir", tokenUrl: "https://payer.test/token", clientId: "k", clientSecret: "env:PAYER_SECRET" }));
  const mine = ok(await w.call(who.admin(S.orgId), "GET", "/v1/providers")); assert.equal(mine.families.find((f: any) => f.family === "insurance").mode, "sandbox"); assert.ok(!JSON.stringify(mine).includes("payer-secret"));
  assert.equal(ok(await w.call(who.admin(T.orgId), "GET", "/v1/providers")).families.find((f: any) => f.family === "insurance").mode, "simulated");
});

test("E47: with the scan ON a clean attachment is stored, malware is refused and never stored, anything unverifiable is refused (fail closed)", async () => {
  ok(await setP(S, "malware_scan", "simulated")); ok(await upload(S));
  const evil = Buffer.concat([Buffer.from(PNG, "base64"), Buffer.from(providers.malware.EICAR)]).toString("base64"); const before = (await rows("select count(*)::int n from attachments where org_id=$1", [S.orgId]))[0].n;
  const bad = await upload(S, evil); assert.equal(bad.body.code, "UPLOAD_QUARANTINED"); assert.equal((await rows("select count(*)::int n from attachments where org_id=$1", [S.orgId]))[0].n, before, "nothing stored");
  assert.deepEqual((await rows("select verdict, accepted from upload_scans where org_id=$1 order by id", [S.orgId])).map((x) => [x.verdict, x.accepted]), [["CLEAN", true], ["INFECTED", false]]);
  ok(await setP(S, "malware_scan", "sandbox", "clamd", { host: "clamd.test", port: "3310" })); stream = async () => { throw new providers.ProviderCallError("NETWORK", true); };
  assert.equal((await upload(S)).body.code, "UPLOAD_NOT_VERIFIED_CLEAN"); stream = async () => Buffer.from("stream: OK\0"); ok(await upload(S));
  assert.equal((await rows("select provenance from upload_scans where org_id=$1 order by id desc limit 1", [S.orgId]))[0].provenance, "SANDBOX");
  stream = async () => Buffer.from("stream: Win.Test.EICAR_HDB-1 FOUND\0"); assert.equal((await upload(S)).body.code, "UPLOAD_QUARANTINED");
});

test("E47 in production only a LIVE scan counts: a simulated scanner is refused", async () => {
  const wp = await createWorld({ providerEnvironment: "prod" });
  try {
    const s = await buildSite(wp, { label: "dpvprod", flags: [...ALL_FLAGS, "dental.upload_scan"] }); ok(await wp.call(who.admin(s.orgId), "PUT", "/v1/providers/malware_scan", { mode: "simulated" }));
    assert.equal((await wp.call(who.dentist(s.orgId), "POST", "/v1/attachments", { attachmentId: "p1", patientRef: s.patient, kind: "XRAY_IMAGE", filename: "a.png", dataBase64: PNG })).body.code, "UPLOAD_NOT_VERIFIED_CLEAN");
  } finally { await wp.close(); }
});

async function claimFor(s: Site, label: string) {
  const dr = who.dentist(s.orgId), adm = who.admin(s.orgId), b = biller(s.orgId);
  ok(await w.call(adm, "PUT", "/v1/config/fee-schedule", { currency: "EGP", pricesMinor: { "KD-EXAM": 30000 } })); ok(await w.call(dr, "POST", "/v1/plans", { planId: `pl-${label}`, patientRef: s.patient, items: [{ id: "i1", procedureCode: "KD-EXAM", phase: 1 }] }));
  ok(await w.call(b, "POST", "/v1/invoices", { invoiceId: `inv-${label}`, patientRef: s.patient, planId: `pl-${label}`, itemIds: ["i1"] })); ok(await w.call(b, "POST", `/v1/invoices/inv-${label}/issue`, {}));
  ok(await w.call(b, "PUT", "/v1/payers/payer-1", { name: "Synthetic Insurer" })); ok(await w.call(b, "PUT", `/v1/patients/${s.patient}/coverage`, { payerId: "payer-1", memberId: "M-1001", validTo: "2030-01-01" }));
  return ok(await w.call(b, "POST", "/v1/claims", { claimId: `cl-${label}`, invoiceId: `inv-${label}`, payerId: "payer-1" }));
}
test("E34: eligibility is recorded (member id hashed); a SIMULATED claim answer is recorded but never moves the claim; a SANDBOX payer answer does, and approval is the payer's word only", async () => {
  const b = biller(S.orgId); await claimFor(S, "a");
  ok(await setP(S, "insurance", "simulated")); const el = ok(await w.call(b, "POST", `/v1/patients/${S.patient}/coverage/payer-1/eligibility`, {})); assert.deepEqual([el.eligible, el.provenance], ["YES", "SIMULATED"]);
  assert.ok(!JSON.stringify(await rows("select * from insurance_requests where org_id=$1", [S.orgId])).includes("M-1001"));
  const sim = ok(await w.call(b, "POST", "/v1/claims/cl-a/provider-submit", {})); assert.deepEqual([sim.provenance, sim.applied, sim.claimState], ["SIMULATED", false, "DRAFT"]);
  ok(await setP(S, "insurance", "sandbox", "fhir_r4", { baseUrl: "https://payer.test/fhir", tokenUrl: "https://payer.test/token", clientId: "k", clientSecret: "env:PAYER_SECRET" }));
  const reply = (outcome: string, amount?: string) => ({ json: { resourceType: "ClaimResponse", id: `CR-${outcome}`, outcome, ...(amount ? { total: [{ category: { coding: [{ code: "benefit" }] }, amount: { value: amount, currency: "EGP" } }] } : {}) } });
  current = new providers.FixtureTransport([{ method: "POST", url: "/token", reply: { json: { access_token: "t", expires_in: 300 } }, times: 20 }, { method: "POST", url: "/Claim", reply: reply("queued") }]);
  const q = ok(await w.call(b, "POST", "/v1/claims/cl-a/provider-submit", {})); assert.deepEqual([q.provenance, q.status, q.applied, q.claimState], ["SANDBOX", "QUEUED", true, "SUBMITTED"]); assert.equal(ok(await w.call(b, "GET", "/v1/claims")).claims.find((c: any) => c.id === "cl-a").claim.payerReference, "CR-queued");
  assert.equal((await w.call(b, "POST", "/v1/claims/cl-a/provider-submit", {})).body.code, "INVALID_TRANSITION", "a claim already at the payer is not submitted again");
  await claimFor(S, "b"); current = new providers.FixtureTransport([{ method: "POST", url: "/token", reply: { json: { access_token: "t", expires_in: 300 } }, times: 20 }, { method: "POST", url: "/Claim", reply: reply("complete", "150.00") }]);
  const part = ok(await w.call(b, "POST", "/v1/claims/cl-b/provider-submit", {})); assert.equal(part.status, "APPROVED"); assert.equal(part.claimState, "PARTIALLY_APPROVED", "the payer approved half: the claim says so"); assert.equal(part.approvedMinor, 15000);
  assert.ok(!current.urls().some((u) => u.includes("payer-secret")));
});

test("E34 permissions and isolation: billing only, another clinic sees nothing", async () => {
  assert.equal((await w.call(who.viewer(S.orgId), "POST", "/v1/claims/cl-a/provider-submit", {})).status, 403);
  for (const t of ["provider_audit", "provider_idempotency", "provider_settings", "insurance_requests", "upload_scans"]) { const seen = await w.db.tenant(T.orgId, async (c) => (await c.query(`select distinct org_id from ${t}`)).rows.map((x) => x.org_id)); assert.ok(seen.every((o) => o === T.orgId), `${t} leaks`); }
});
