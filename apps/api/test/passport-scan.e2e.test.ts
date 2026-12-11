import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { buildSite, createWorld, rejectsCode, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { buildServer } from "../src/http.ts";
import { MockMarketplacePassportClient, PassportClientError, RealMarketplacePassportClient, parseMockToken, passportMode, signKiorlyRequest } from "../src/kiorex-passport.client.ts";
import { draftFromFields } from "../src/passport-scan.ts";

/** Provider-side Kiorex Passport scan (mock mode) for Radiology. Synthetic people only. */
let w: World; let A: Site; let B: Site;
before(async () => { w = await createWorld(); A = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "psa" }); B = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "psb" }); });
after(async () => { await w.close(); });

const tok = (scenario: string, person = "p1") => `kxhp1.mock.${scenario}.${person}_${randomUUID().slice(0, 8)}`;
const scan = async (s: Site, scenario = "approve", person = "p1") => {
  const r = who.reception(s.orgId);
  const first = await w.app.passportRedeem(r, tok(scenario, person)); assert.equal(first.status, "PENDING_PATIENT_APPROVAL");
  assert.equal((await w.app.passportApproval(r, (first as { approvalId: string }).approvalId)).status, "PENDING_PATIENT_APPROVAL");
  return await w.app.passportApproval(r, (first as { approvalId: string }).approvalId) as any;
};
const audits = (orgId: string, action: string) => w.db.system(async (c) => (await c.query("select entity_id, detail from audit_log where org_id=$1 and action=$2", [orgId, action])).rows);

test("pending, then granted with only the granted fields and a draft; scanning creates nothing", async () => {
  const before = (await w.db.system(async (c) => (await c.query("select count(*)::int n from patients where org_id=$1", [A.orgId])).rows[0].n)) as number;
  const g = await scan(A, "partial", "p2");
  assert.equal(g.status, "GRANTED"); assert.deepEqual(g.grantedFields, ["name", "dob"]); assert.deepEqual(g.notGrantedFields, ["sex", "phone", "nationalIdLast4"]);
  assert.equal(g.fields.phone, undefined); assert.equal(g.draft.phone, undefined); assert.equal(g.draft.dob, "1984-11-02");
  assert.equal(g.match.candidates.length, 0); assert.equal(g.linkedPatientKey, null);
  assert.equal(await w.db.system(async (c) => (await c.query("select count(*)::int n from patients where org_id=$1", [A.orgId])).rows[0].n), before);
});

test("CREATE stores the pseudonym (not patient_key); a second scan is linked; a duplicate CREATE and a CREATE of an existing person are refused", async () => {
  const r = who.reception(A.orgId); const g = await scan(A, "approve", "p1");
  const c = await w.app.passportConfirm(r, { action: "CREATE", kiorexPatientRef: g.kiorexPatientRef, draft: { fullName: g.draft.fullName, dob: g.draft.dob, phone: g.draft.phone, sex: g.draft.sex } });
  assert.match(c.patientKey, /^pk_/); assert.notEqual(c.patientKey, g.kiorexPatientRef, "the pseudonym never becomes patient_key");
  const row = await w.db.system(async (x) => (await x.query("select patient_key, kiorex_passport_ref from patients where org_id=$1 and kiorex_passport_ref=$2", [A.orgId, g.kiorexPatientRef])).rows[0]);
  assert.equal(row.patient_key, c.patientKey);
  const again = await w.app.passportRedeem(r, tok("granted", "p1")) as any;
  assert.equal(again.linkedPatientKey, c.patientKey);
  await rejectsCode(w.app.passportConfirm(r, { action: "CREATE", kiorexPatientRef: g.kiorexPatientRef, draft: { fullName: "Someone Else", dob: "1990-01-01", sex: "F" as const, phone: "01099990001" } }), "PASSPORT_REF_ALREADY_LINKED");
  // an existing person (same phone, name and dob) cannot be silently re-created: staff must LINK
  const existing = await w.app.registerPatient(r, { fullName: "كريم سمير عادل", dob: "1984-11-02", phone: "01000000102", sex: "M" });
  const k = await w.app.passportRedeem(r, tok("granted", "p2")) as any;
  assert.equal(k.match.candidates[0].patientKey, existing.patientKey);
  await rejectsCode(w.app.passportConfirm(r, { action: "CREATE", kiorexPatientRef: k.kiorexPatientRef, draft: { fullName: k.draft.fullName, dob: k.draft.dob, phone: k.draft.phone, sex: k.draft.sex } }), "PATIENT_ALREADY_EXISTS");
  assert.equal(await w.db.system(async (x) => (await x.query("select kiorex_passport_ref from patients where patient_key=$1", [existing.patientKey])).rows[0].kiorex_passport_ref), null, "never linked automatically");
  // a lookalike in another script is stopped by the older dob + phone rule (DUPLICATE_SUSPECTED) unless staff justify it
  await rejectsCode(w.app.passportConfirm(r, { action: "CREATE", kiorexPatientRef: k.kiorexPatientRef, draft: { fullName: "Karim Samir Adel", dob: "1984-11-02", sex: "M" as const, phone: "+201000000102" } }), "DUPLICATE_SUSPECTED");
  const l = await w.app.passportConfirm(r, { action: "LINK", kiorexPatientRef: k.kiorexPatientRef, patientKey: existing.patientKey });
  assert.deepEqual([l.action, l.patientKey, "alreadyLinked" in l ? l.alreadyLinked : null], ["LINK", existing.patientKey, false]);
});

test("LINK refuses a ref linked elsewhere, a patient linked to a different person and a patient of another organisation", async () => {
  const r = who.reception(A.orgId);
  const a = await scan(A, "approve", "p3");
  const c1 = await w.app.registerPatient(r, { fullName: "Link Target One", sex: "F" as const, dob: "1970-01-01", phone: "01077770001" });
  const c2 = await w.app.registerPatient(r, { fullName: "Link Target Two", sex: "F" as const, dob: "1971-01-01", phone: "01077770002" });
  await w.app.passportConfirm(r, { action: "LINK", kiorexPatientRef: a.kiorexPatientRef, patientKey: c1.patientKey });
  await rejectsCode(w.app.passportConfirm(r, { action: "LINK", kiorexPatientRef: a.kiorexPatientRef, patientKey: c2.patientKey }), "PASSPORT_REF_ALREADY_LINKED");
  const b = await scan(A, "approve", "p4");
  await rejectsCode(w.app.passportConfirm(r, { action: "LINK", kiorexPatientRef: b.kiorexPatientRef, patientKey: c1.patientKey }), "PATIENT_LINKED_TO_OTHER_PASSPORT");
  const foreign = await w.app.registerPatient(who.reception(B.orgId), { fullName: "Other Org Person", sex: "F" as const, dob: "1980-01-01", phone: "01077770003" });
  await rejectsCode(w.app.passportConfirm(r, { action: "LINK", kiorexPatientRef: b.kiorexPatientRef, patientKey: foreign.patientKey }), "NOT_FOUND");
  await rejectsCode(w.app.passportConfirm(r, { action: "CREATE", kiorexPatientRef: "nope", draft: { fullName: "X Y", dob: "1990-01-01", phone: "01011110000" } }), "PASSPORT_REF_INVALID");
  await rejectsCode(w.app.passportConfirm(r, { action: "LINK", kiorexPatientRef: b.kiorexPatientRef }), "PATIENT_KEY_REQUIRED");
});

test("expired, invalid and replayed codes give closed codes; deny, expire and revoke end the request without data", async () => {
  const r = who.reception(A.orgId);
  await rejectsCode(w.app.passportRedeem(r, tok("expired")), "PASSPORT_TOKEN_EXPIRED");
  await rejectsCode(w.app.passportRedeem(r, "kxhp1.mock.invalid.x"), "PASSPORT_TOKEN_INVALID");
  await rejectsCode(w.app.passportRedeem(r, "short"), "PASSPORT_TOKEN_INVALID");
  const once = tok("approve"); await w.app.passportRedeem(r, once);
  await rejectsCode(w.app.passportRedeem(r, once), "PASSPORT_TOKEN_REPLAYED");
  for (const [s, st] of [["deny", "DENIED"], ["expire", "EXPIRED"], ["revoke", "REVOKED"]] as const) {
    const p = await w.app.passportRedeem(r, tok(s)) as any; await w.app.passportApproval(r, p.approvalId);
    const end = await w.app.passportApproval(r, p.approvalId) as any; assert.equal(end.status, st); assert.equal(end.fields, undefined);
  }
});

test("cross-organisation isolation, permission and audit content", async () => {
  const r = who.reception(A.orgId); const p = await w.app.passportRedeem(r, tok("approve", "p5")) as any;
  await rejectsCode(w.app.passportApproval(who.reception(B.orgId), p.approvalId), "PASSPORT_APPROVAL_NOT_FOUND");
  const mine = await scan(A, "approve", "p5"); const theirs = await scan(B, "approve", "p5");
  assert.notEqual(mine.kiorexPatientRef, theirs.kiorexPatientRef); assert.equal(theirs.match.candidates.length, 0);
  await rejectsCode(w.app.passportRedeem(who.tech(A.orgId, { permissions: ["radiology.view"] }), tok("granted")), "FORBIDDEN");
  const text = JSON.stringify([...(await audits(A.orgId, "PASSPORT_SCAN_OUTCOME")), ...(await audits(A.orgId, "PASSPORT_SCAN_REFUSED")), ...(await audits(A.orgId, "PATIENT_PASSPORT_LINKED"))]);
  assert.ok(text.length > 10);
  for (const v of ["kxhp1", "kxpr_", "منى", "Mona", "+2010", "1984-11-02"]) assert.equal(text.includes(v), false, v);
});

test("HTTP routes: redeem, poll and confirm over the real server", async () => {
  const server: Server = buildServer(w.app, w.tokens); await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const auth = { authorization: `Bearer ${w.tokens.sign(who.reception(A.orgId), 600)}`, "content-type": "application/json" };
  try {
    const r1 = await fetch(`${base}/v1/patients/identity/passport/redeem`, { method: "POST", headers: auth, body: JSON.stringify({ token: tok("approve", "p4") }) });
    const b1 = await r1.json() as any; assert.equal(r1.status, 200); assert.equal(b1.status, "PENDING_PATIENT_APPROVAL");
    await fetch(`${base}/v1/patients/identity/passport/approvals/${b1.approvalId}`, { headers: auth });
    const g = await (await fetch(`${base}/v1/patients/identity/passport/approvals/${b1.approvalId}`, { headers: auth })).json() as any; assert.equal(g.status, "GRANTED");
    const bad = await fetch(`${base}/v1/patients/identity/passport/redeem`, { method: "POST", headers: auth, body: JSON.stringify({ token: "kxhp1.mock.expired.zz" }) });
    assert.equal(bad.status, 410); assert.equal(((await bad.json()) as any).error, "PASSPORT_TOKEN_EXPIRED");
    assert.equal((await fetch(`${base}/v1/patients/identity/passport/redeem`, { method: "POST", body: "{}" })).status, 401);
  } finally { await new Promise((res) => server.close(res)); }
});

test("mock client: modes, token shape, single use, per-organisation pseudonym", async () => {
  assert.equal(passportMode({}), "mock"); assert.equal(passportMode({ KIOREX_PASSPORT_MODE: "real" }), "real");
  assert.deepEqual(parseMockToken("kxhp1.mock.approve.p1_ab"), { scenario: "approve", nonce: "p1_ab" }); assert.equal(parseMockToken("kxhp1.x"), null);
  const c = new MockMarketplacePassportClient();
  assert.equal((await c.redeem("o1", null, { token: "kxhp1.mock.granted.p3_x" })).kind, "GRANTED");
  await assert.rejects(c.redeem("o1", null, { token: "kxhp1.mock.granted.p3_x" }), (e: PassportClientError) => e.code === "PASSPORT_TOKEN_REPLAYED");
  assert.notEqual(MockMarketplacePassportClient.refOf("o1", "p1"), MockMarketplacePassportClient.refOf("o2", "p1"));
  assert.deepEqual(draftFromFields({ name: { en: "Only English" } }), { fullName: "Only English", nameEn: "Only English" }); assert.equal(draftFromFields({ dob: "1990-01-01" }), null);
});

test("real client: partner request signature matches the contracts scheme, the secret is never sent, refusals map", async () => {
  const conn = { baseUrl: "http://kiorex.test", clientKey: "rad_key_1", clientSecret: "s".repeat(24) };
  const h = signKiorlyRequest(conn, "POST", "/api/v1/partner/passport/redeem?x=1", '{"a":1}', { timestamp: "1700000000000", nonce: "n-1" });
  const canonical = `1700000000000\nn-1\nPOST\n/api/v1/partner/passport/redeem\n${createHash("sha256").update('{"a":1}').digest("hex")}`;
  assert.equal(h["X-Kiorly-Signature"], createHmac("sha256", conn.clientSecret).update(canonical).digest("base64url")); assert.equal(Object.keys(h).some((k) => /secret/i.test(k)), false);
  let seen: { url?: string; init?: RequestInit } = {};
  const fake = (status: number, body: unknown) => (async (url: string, init: RequestInit) => { seen = { url, init }; return new Response(JSON.stringify(body), { status }); }) as unknown as typeof fetch;
  const r = await new RealMarketplacePassportClient(fake(202, { status: "PENDING_PATIENT_APPROVAL", approvalId: "ap1", pollAfterSeconds: 3 })).redeem("o", conn, { token: "kxhp1.a.b" });
  assert.equal(r.kind, "PENDING"); assert.equal(seen.url, "http://kiorex.test/api/v1/partner/passport/redeem"); assert.equal(JSON.parse(String(seen.init!.body)).providerProduct, "RADIOLOGY");
  await assert.rejects(new RealMarketplacePassportClient(fake(410, { code: "PASSPORT_TOKEN_EXPIRED" })).redeem("o", conn, { token: "t" }), (e: PassportClientError) => e.status === 410 && e.code === "PASSPORT_TOKEN_EXPIRED");
  await assert.rejects(new RealMarketplacePassportClient(fake(200, {})).redeem("o", null, { token: "t" }), (e: PassportClientError) => e.code === "PASSPORT_NOT_CONNECTED");
});
