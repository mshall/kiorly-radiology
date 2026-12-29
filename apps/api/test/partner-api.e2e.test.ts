// G-XP-01 (decisions 2a-A, 2b-A): the Radiology partner API Kiorly calls, contract @kiorly/contracts 1.35.0. Real RS256 tokens signed by a test key and verified
// against a JWKS served by a stand-in Passport; everything over HTTP. Fails closed without configuration; launch-locked flag radiology.partner_api; ids only.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { buildSite, createWorld, slot, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { buildServer } from "../src/http.ts";
import { passportVerifier } from "../src/passport-token.ts";
import type { Principal } from "../src/auth.ts";

const ISS = "https://passport.test", AUD = "kiorly-radiology", CLIENT = "kiorly-marketplace";
const kp = generateKeyPairSync("rsa", { modulusLength: 2048 }), other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...kp.publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
let jwksUp = true;
const fakeFetch = (async (url: string) => { if (!jwksUp || url !== `${ISS}/jwks`) throw new Error("down"); return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 }); }) as unknown as typeof fetch;
const b64u = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
function token(claims: Record<string, unknown> = {}, o: { key?: typeof kp.privateKey; kid?: string; alg?: string } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: o.alg ?? "RS256", kid: o.kid ?? "k1", typ: "JWT" }), p = b64u({ iss: ISS, aud: AUD, gty: "client_credentials", client_id: CLIENT, scope: "radiology.partner.read radiology.partner.book", iat: now, exp: now + 300, ...claims });
  const sig = createSign("RSA-SHA256").update(`${h}.${p}`).sign(o.key ?? kp.privateKey).toString("base64url");
  return `Bearer ${h}.${p}.${sig}`;
}

let w: World; let S: Site; let base = ""; let srv: ReturnType<typeof buildServer>;
let bare: World; let bareBase = ""; let bareSrv: ReturnType<typeof buildServer>;
const svc = (org: string): Principal => ({ userId: "kiorly-marketplace", orgId: org, role: "SERVICE", permissions: ["radiology.inbox.deliver"], departmentIds: "*" });
const call = async (b: string, method: string, path: string, auth?: string, body?: unknown) => { const r = await fetch(b + path, { method, headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, body: await r.json() as any }; };
const digest = "c".repeat(64);
const announce = async (ref: string, patientRef = "clinic-pt") => w.app.deliverInbound(svc(S.orgId), { source: "kiorly", event: { eventId: randomUUID(), type: "RadiologyReferralIssued", aggregateType: "RadiologyReferral", aggregateId: ref, occurredAt: "2027-01-10T08:00:00.000Z",
  data: { referralId: ref, clinicId: "clinic-x", patientRef, version: 1, modality: "US", priority: "ROUTINE", issuedAt: "2027-01-10T08:00:00.000Z", validUntil: "2027-02-10T08:00:00.000Z", digestSha256: digest, trustLevel: "PLATFORM_ATTESTED", consentToken: `ct-${ref}` } } });
const bookBody = (sourceRef: string, ref: string, at: string, extra: Record<string, unknown> = {}) => ({ sourceRef, facilityId: S.branchId, serviceId: S.usService, slotStartsAt: at, patient: { kiorlyPatientRef: "kxp-partner-1" }, referral: { referralId: ref, version: 1, digestSha256: digest, consentToken: `ct-${ref}` }, ...extra });
const flags = (on: boolean) => w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: ["radiology.enabled", "radiology.marketplace", "radiology.inbound_inbox", ...(on ? ["radiology.partner_api"] : [])], gateEvidence: { "radiology.enabled": "G", "radiology.marketplace": "G", "radiology.inbound_inbox": "G", ...(on ? { "radiology.partner_api": "G-test" } : {}) } }, "partner test");

before(async () => {
  w = await createWorld(() => ({ partnerVerify: passportVerifier({ issuer: ISS, audience: AUD, jwksUrl: `${ISS}/jwks`, allowedClients: [CLIENT] }, { fetch: fakeFetch }) }));
  S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: true, label: "partner" });
  await w.db.system((c) => c.query("update patients set kiorly_passport_ref='kxp-partner-1' where org_id=$1 and patient_key=$2", [S.orgId, S.patientKey]));
  srv = buildServer(w.app, w.tokens); await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r())); base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  bare = await createWorld(); bareSrv = buildServer(bare.app, bare.tokens); await new Promise<void>((r) => bareSrv.listen(0, "127.0.0.1", () => r())); bareBase = `http://127.0.0.1:${(bareSrv.address() as AddressInfo).port}`;
});
after(async () => { srv.close(); bareSrv.close(); await w.close(); await bare.close(); });

test("fails closed: an unconfigured centre answers 503 PARTNER_API_NOT_CONFIGURED to every call, with the contract error shape", async () => {
  for (const [m, p] of [["GET", "/partner/v1/facilities"], ["POST", "/partner/v1/bookings"], ["GET", "/partner/v1/bookings/x"]] as const) {
    const r = await call(bareBase, m, p, token(), m === "POST" ? {} : undefined); assert.equal(r.status, 503); assert.deepEqual(Object.keys(r.body).sort(), ["code", "message"]); assert.equal(r.body.code, "PARTNER_API_NOT_CONFIGURED");
  }
});

test("only a valid Passport client-credentials token is accepted: issuer, audience, signature, key, expiry, grant, client and scope are all checked", async () => {
  const bad: [string | undefined, string][] = [
    [undefined, "UNAUTHENTICATED"], [w.tokens.sign(who.admin(S.orgId), 60) ? `Bearer ${w.tokens.sign(who.admin(S.orgId), 60)}` : "", "UNAUTHENTICATED"],
    [token({ iss: "https://evil.test" }), "UNAUTHENTICATED"], [token({ aud: "kiorly-lab" }), "UNAUTHENTICATED"], [token({}, { key: other.privateKey }), "UNAUTHENTICATED"],
    [token({}, { kid: "k9" }), "UNAUTHENTICATED"], [token({ exp: Math.floor(Date.now() / 1000) - 600 }), "UNAUTHENTICATED"], [token({ gty: "authorization_code", sub: "a-patient" }), "UNAUTHENTICATED"],
    [token({ client_id: "someone-else" }), "UNAUTHENTICATED"], [token({}, { alg: "HS256" }), "UNAUTHENTICATED"], [token({ scope: "radiology.partner.book" }), "FORBIDDEN_SCOPE"],
  ];
  for (const [auth, code] of bad) { const r = await call(base, "GET", "/partner/v1/facilities", auth); assert.equal(r.body.code, code, `${auth?.slice(0, 40)} -> ${JSON.stringify(r.body)}`); assert.equal(r.status, code === "FORBIDDEN_SCOPE" ? 403 : 401); }
  assert.equal((await call(base, "POST", "/partner/v1/bookings", token({ scope: "radiology.partner.read" }), {})).body.code, "FORBIDDEN_SCOPE", "read scope cannot book");
  jwksUp = false; const down = await call(base, "GET", "/partner/v1/facilities", token({}, { kid: "k-rotated" })); jwksUp = true;
  assert.ok(down.status === 503 || down.status === 401, "a JWKS outage never lets a token through");
});

test("off by default: with radiology.partner_api off the facility is not listed and its services answer 403 FEATURE_DISABLED", async () => {
  assert.deepEqual((await call(base, "GET", "/partner/v1/facilities", token())).body, []);
  const r = await call(base, "GET", `/partner/v1/facilities/${S.branchId}/services`, token()); assert.equal(r.status, 403); assert.equal(r.body.code, "FEATURE_DISABLED");
});

test("facilities, services and slots: open facilities with their modalities, the four switches, free 30-minute slots in a window of at most 14 days", async () => {
  await flags(true);
  const f = (await call(base, "GET", "/partner/v1/facilities", token())).body; assert.equal(f.length, 1); assert.deepEqual(f[0].modalities.sort(), ["CT", "US"]); assert.equal(f[0].organizationId, S.orgId);
  const s = (await call(base, "GET", `/partner/v1/facilities/${S.branchId}/services`, token())).body; assert.ok(s.some((x: any) => x.serviceId === S.usService && x.switches.service === true && x.currency === "EGP"));
  const sl = await call(base, "GET", `/partner/v1/facilities/${S.branchId}/slots?serviceId=${S.usService}&from=2027-01-12T06:00:00.000Z&to=2027-01-12T09:00:00.000Z`, token());
  assert.equal(sl.status, 200); assert.equal(sl.body.length, 6); assert.deepEqual(Object.keys(sl.body[0]).sort(), ["endsAt", "startsAt"]);
  assert.equal((await call(base, "GET", `/partner/v1/facilities/${S.branchId}/slots?serviceId=${S.usService}&from=2027-01-12T06:00:00.000Z&to=2027-02-12T09:00:00.000Z`, token())).body.code, "INVALID_INPUT");
  assert.equal((await call(base, "GET", `/partner/v1/facilities/no-such/services`, token())).status, 404);
});

test("book: a linked patient with the received referral and its consent token is booked and confirmed; the same sourceRef is a replay; the slot is then taken; status and cancel", async () => {
  await announce("rr-p1");
  const at = "2027-01-12T06:00:00.000Z";
  const r = await call(base, "POST", "/partner/v1/bookings", token(), bookBody("kx_ib_1", "rr-p1", at)); assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.status, "CONFIRMED"); assert.equal(r.body.created, true);
  const again = await call(base, "POST", "/partner/v1/bookings", token(), bookBody("kx_ib_1", "rr-p1", at)); assert.equal(again.status, 200); assert.equal(again.body.created, false); assert.equal(again.body.bookingRef, r.body.bookingRef);
  const b = (await w.db.system((c) => c.query("select channel, state, referral_id from bookings where id=$1", [r.body.bookingRef]))).rows[0]; assert.equal(b.channel, "KIORLY"); assert.equal(b.state, "CONFIRMED");
  const slots = (await call(base, "GET", `/partner/v1/facilities/${S.branchId}/slots?serviceId=${S.usService}&from=2027-01-12T06:00:00.000Z&to=2027-01-12T07:00:00.000Z`, token())).body;
  assert.ok(!slots.some((x: any) => x.startsAt === at), "the booked time is no longer offered");
  await announce("rr-p2"); assert.equal((await call(base, "POST", "/partner/v1/bookings", token(), bookBody("kx_ib_2", "rr-p2", at))).body.code, "SLOT_UNAVAILABLE");
  const st = (await call(base, "GET", "/partner/v1/bookings/kx_ib_1", token())).body; assert.deepEqual([st.status, st.modality, st.facilityId, st.startsAt], ["CONFIRMED", "US", S.branchId, at]);
  assert.deepEqual((await call(base, "POST", "/partner/v1/bookings/kx_ib_1/cancel", token())).body, { status: "CANCELLED" });
  assert.deepEqual((await call(base, "POST", "/partner/v1/bookings/kx_ib_1/cancel", token())).body, { status: "CANCELLED" }, "cancel is idempotent");
  assert.equal((await call(base, "GET", "/partner/v1/bookings/kx_ib_1", token())).body.status, "CANCELLED");
  assert.equal((await call(base, "GET", "/partner/v1/bookings/unknown", token())).status, 404);
});

test("refusals: patient not linked, referral never received, digest or version mismatch, wrong consent token, withdrawn referral, marketplace closed", async () => {
  const at = "2027-01-12T08:00:00.000Z"; await announce("rr-p3");
  const code = async (body: unknown) => (await call(base, "POST", "/partner/v1/bookings", token(), body)).body.code;
  assert.equal(await code(bookBody("kx_r1", "rr-p3", at, { patient: { kiorlyPatientRef: "kxp-unknown" } })), "PATIENT_NOT_LINKED");
  assert.equal(await code(bookBody("kx_r2", "rr-never", at)), "REFERRAL_REQUIRED");
  assert.equal(await code({ ...bookBody("kx_r3", "rr-p3", at), referral: { referralId: "rr-p3", version: 1, digestSha256: "d".repeat(64), consentToken: "ct-rr-p3" } }), "REFERRAL_NOT_VALID");
  assert.equal(await code({ ...bookBody("kx_r4", "rr-p3", at), referral: { referralId: "rr-p3", version: 1, digestSha256: digest, consentToken: "wrong" } }), "REFERRAL_NOT_VALID");
  await w.app.deliverInbound(svc(S.orgId), { source: "kiorly", event: { eventId: randomUUID(), type: "RadiologyReferralCancelled", aggregateType: "RadiologyReferral", aggregateId: "rr-p3", occurredAt: "2027-01-10T09:00:00.000Z", data: { referralId: "rr-p3", clinicId: "clinic-x", patientRef: "clinic-pt", version: 1, reasonCode: "CLINICAL_CHANGE", cancelledAt: "2027-01-10T09:00:00.000Z" } } });
  assert.equal(await code(bookBody("kx_r5", "rr-p3", at)), "REFERRAL_WITHDRAWN");
  await announce("rr-p4"); await w.app.setMarketplaceSwitch(who.admin(S.orgId), "service", S.usService, false, "closed for the test");
  assert.equal(await code(bookBody("kx_r6", "rr-p4", at)), "MARKETPLACE_CLOSED");
  await w.app.setMarketplaceSwitch(who.admin(S.orgId), "service", S.usService, true, "reopen");
  assert.equal((await call(base, "POST", "/partner/v1/bookings", token(), { sourceRef: "bad ref!" })).status, 400);
  const leaked = JSON.stringify(await w.db.system((c) => c.query("select payload from inbound_events"))).includes("ct-rr-"); assert.equal(leaked, false, "consent tokens are never stored");
});

test("cancel is refused once the examination has started", async () => {
  await announce("rr-p5"); const r = await call(base, "POST", "/partner/v1/bookings", token(), bookBody("kx_ib_5", "rr-p5", "2027-01-12T07:00:00.000Z")); assert.equal(r.status, 201);
  const recep = who.reception(S.orgId), tech = who.tech(S.orgId); void slot;
  await w.app.bookingEvent(recep, r.body.bookingRef, "check_in", "ci-kx5"); const ex = await w.app.createExam(recep, r.body.bookingRef);
  await w.db.system((c) => c.query("update exams set state='IN_PROGRESS' where id=$1", [ex.examId])); void tech;
  const c = await call(base, "POST", "/partner/v1/bookings/kx_ib_5/cancel", token()); assert.equal(c.status, 409); assert.equal(c.body.code, "NOT_CANCELLABLE");
  assert.equal((await call(base, "GET", "/partner/v1/bookings/kx_ib_5", token())).body.status, "IN_PROGRESS");
});

test("1.36.0 relay: Kiorly relays a referral into the centre's inbox with radiology.partner.inbox; duplicates are ignored; unknown or disconnected organisations are 404; then the referral can be booked", async () => {
  const ev = { eventId: randomUUID(), type: "RadiologyReferralIssued", aggregateType: "RadiologyReferral", aggregateId: "rr-relay", occurredAt: "2027-01-10T08:00:00.000Z",
    data: { referralId: "rr-relay", clinicId: "clinic-x", patientRef: "clinic-pt", version: 1, modality: "US", priority: "ROUTINE", issuedAt: "2027-01-10T08:00:00.000Z", validUntil: "2027-02-10T08:00:00.000Z", digestSha256: digest, trustLevel: "PLATFORM_ATTESTED", consentToken: "ct-rr-relay" } };
  assert.equal((await call(base, "POST", "/partner/v1/inbound/events", token({ scope: "radiology.partner.read" }), { organizationId: S.orgId, source: "kiorly", event: ev })).body.code, "FORBIDDEN_SCOPE");
  const r = await call(base, "POST", "/partner/v1/inbound/events", token({ scope: "radiology.partner.inbox radiology.partner.book" }), { organizationId: S.orgId, source: "kiorly", event: ev });
  assert.equal(r.status, 202); assert.deepEqual(r.body, { outcome: "APPLIED", eventId: ev.eventId });
  assert.equal((await call(base, "POST", "/partner/v1/inbound/events", token({ scope: "radiology.partner.inbox" }), { organizationId: S.orgId, source: "kiorly", event: ev })).body.outcome, "DUPLICATE_IGNORED");
  assert.equal((await call(base, "POST", "/partner/v1/inbound/events", token({ scope: "radiology.partner.inbox" }), { organizationId: "no-such-org", source: "kiorly", event: ev })).status, 404);
  assert.equal((await call(base, "POST", "/partner/v1/inbound/events", token({ scope: "radiology.partner.inbox" }), { organizationId: S.orgId, source: "clinic", event: ev })).body.code, "INVALID_INPUT");
  const b = await call(base, "POST", "/partner/v1/bookings", token(), bookBody("kx_relay_1", "rr-relay", "2027-01-12T09:00:00.000Z")); assert.equal(b.status, 201, JSON.stringify(b.body));
});

test("1.36.0 read-through: released reports of the linked patient only, no name or date of birth, imagesAvailable false; unknown reference answers []; another patient's or an unreleased report is 404", async () => {
  const rd = token({ scope: "radiology.partner.reports" }); const path = (p: string) => `${p}?facilityId=${S.branchId}`;
  assert.deepEqual((await call(base, "GET", path("/partner/v1/patients/kxp-nobody/reports"), rd)).body, [], "unknown reference: empty, never 404");
  assert.equal((await call(base, "GET", path("/partner/v1/patients/kxp-partner-1/reports"), token({ scope: "radiology.partner.read" }))).body.code, "FORBIDDEN_SCOPE");
  const { fullFlow } = await import("./helpers.ts");
  const f = await fullFlow(w, S, { hh: "13" }); // signed, not released yet
  assert.deepEqual((await call(base, "GET", path("/partner/v1/patients/kxp-partner-1/reports"), rd)).body, [], "a signed but unreleased report is not listed");
  assert.equal((await call(base, "GET", path(`/partner/v1/patients/kxp-partner-1/reports/${f.reportId}`), rd)).status, 404);
  await w.app.releaseReport(f.rad, f.reportId);
  const list = (await call(base, "GET", path("/partner/v1/patients/kxp-partner-1/reports"), rd)).body;
  assert.equal(list.length, 1); assert.deepEqual([list[0].reportId, list[0].state, list[0].facilityId], [f.reportId, "RELEASED", S.branchId]);
  const one = await call(base, "GET", path(`/partner/v1/patients/kxp-partner-1/reports/${f.reportId}`), rd);
  assert.equal(one.status, 200); assert.equal(one.body.imagesAvailable, false); assert.equal(one.body.document.state, "RELEASED"); assert.match(one.body.document.contentHash, /^[a-f0-9]{64}$/);
  assert.ok(!("patientName" in one.body.document) && !("patientDob" in one.body.document) && !JSON.stringify(one.body).includes("Synthetic Patient"), "no name or date of birth");
  await w.db.system((c) => c.query("insert into patients(id,org_id,patient_key,full_name,dob,phone_hash,kiorly_passport_ref) values('pt-other',$1,'pk-other','Other Synthetic','1980-01-01','h','kxp-other')", [S.orgId]));
  assert.equal((await call(base, "GET", path(`/partner/v1/patients/kxp-other/reports/${f.reportId}`), rd)).status, 404, "another patient's reference cannot read it");
});

test("1.39.0 licence evidence: absent until recorded; an admin records it with a reason (audited, validated); the facility then carries it and matches the contract", async () => {
  await flags(true);
  const { readFileSync } = await import("node:fs"); const { createRequire } = await import("node:module");
  const doc = JSON.parse(readFileSync(createRequire(import.meta.url).resolve("@kiorly/contracts/openapi/kiorly-radiology-partner.v1.openapi.json"), "utf8"));
  const facilityProps = Object.keys(doc.components.schemas.Facility.properties);
  const list = async () => (await call(base, "GET", "/partner/v1/facilities", token())).body as Record<string, unknown>[];
  const f0 = (await list())[0]!; for (const k of ["licenceNo", "licenceValidUntil", "radiationLicenceNo", "radiationLicenceValidUntil"]) assert.ok(!(k in f0), `${k} absent when not recorded`);
  const staff = (p: Principal) => `Bearer ${w.tokens.sign(p, 60)}`;
  const put = (p: Principal, body: unknown) => call(base, "PUT", `/v1/branches/${S.branchId}/licences`, staff(p), body);
  const rec = { licenceNo: "FL-2026/0042", licenceValidUntil: "2027-06-30", radiationLicenceNo: "RAD 1234", radiationLicenceValidUntil: "2027-01-31", reason: "licences on file" };
  assert.equal((await put(who.doctor(S.orgId), rec)).status, 403, "only an administrator records licences");
  assert.equal((await put(who.admin(S.orgId), { ...rec, reason: "" })).body.error, "REASON_REQUIRED");
  assert.equal((await put(who.admin(S.orgId), { ...rec, licenceValidUntil: "2027-02-30" })).body.error, "INVALID_INPUT", "an impossible date is refused");
  assert.equal((await put(who.admin(S.orgId), { ...rec, radiationLicenceNo: "<script>" })).body.error, "INVALID_INPUT");
  assert.equal((await put(who.admin(S.orgId), rec)).status, 200);
  const f1 = (await list())[0]!;
  assert.deepEqual({ a: f1.licenceNo, b: f1.licenceValidUntil, c: f1.radiationLicenceNo, d: f1.radiationLicenceValidUntil }, { a: "FL-2026/0042", b: "2027-06-30", c: "RAD 1234", d: "2027-01-31" });
  for (const k of Object.keys(f1)) assert.ok(facilityProps.includes(k), `${k} is a Facility property in contracts 1.39.0`);
  const audit = await w.db.system((c) => c.query("select detail from audit_log where org_id=$1 and action='BRANCH_LICENCES_RECORDED'", [S.orgId]));
  assert.equal(audit.rowCount, 1); assert.equal(audit.rows[0].detail.reason, "licences on file");
  assert.equal((await put(who.admin(S.orgId), { licenceNo: "FL-2026/0042", licenceValidUntil: "2027-06-30", reason: "radiation licence withdrawn" })).status, 200);
  const f2 = (await list())[0]!; assert.ok(!("radiationLicenceNo" in f2) && !("radiationLicenceValidUntil" in f2), "an omitted field is cleared"); assert.equal(f2.licenceNo, "FL-2026/0042");
});

test("S01 holds through the partner API: the app holds a free slot (not offered to anyone else), books it with the hold, or lets it go", async () => {
  await announce("rr-h1"); const at = "2027-01-13T07:00:00.000Z";
  const h = await call(base, "POST", "/partner/v1/holds", token(), { facilityId: S.branchId, serviceId: S.usService, slotStartsAt: at }); assert.equal(h.status, 201, JSON.stringify(h.body));
  assert.match(h.body.holdId, /^hold_/); assert.ok(Date.parse(h.body.holdExpiresAt) > Date.parse(w.now()));
  const slots = (await call(base, "GET", `/partner/v1/facilities/${S.branchId}/slots?serviceId=${S.usService}&from=2027-01-13T06:00:00.000Z&to=2027-01-13T09:00:00.000Z`, token())).body;
  assert.ok(!slots.some((x: any) => x.startsAt === at), "a held slot is not offered");
  assert.equal((await call(base, "POST", "/partner/v1/holds", token(), { facilityId: S.branchId, serviceId: S.usService, slotStartsAt: at })).body.code, "SLOT_UNAVAILABLE");
  const b = await call(base, "POST", "/partner/v1/bookings", token(), { ...bookBody("kx_ih_1", "rr-h1", at), holdId: h.body.holdId }); assert.equal(b.status, 201, JSON.stringify(b.body)); assert.equal(b.body.status, "CONFIRMED");
  assert.equal((await call(base, "POST", "/partner/v1/bookings", token(), { ...bookBody("kx_ih_2", "rr-h1", "2027-01-13T08:00:00.000Z"), holdId: h.body.holdId })).body.code, "HOLD_MISMATCH");
  const h2 = await call(base, "POST", "/partner/v1/holds", token(), { facilityId: S.branchId, serviceId: S.usService, slotStartsAt: "2027-01-13T08:00:00.000Z" }); assert.equal(h2.status, 201);
  assert.equal((await call(base, "POST", `/partner/v1/facilities/${S.branchId}/holds/${h2.body.holdId}/release`, token())).body.state, "RELEASED");
  assert.equal((await call(base, "POST", "/partner/v1/holds", token({ scope: "radiology.partner.read" }), { facilityId: S.branchId, serviceId: S.usService, slotStartsAt: at })).body.code, "FORBIDDEN_SCOPE");
});

test("OB-29 handshake: Kiorly's Passport client-credentials ping is accepted with a valid token only; it reveals no centre data, and says only whether a centre is reachable", async () => {
  // fails closed with no Passport trust; a bad signature, another audience or a missing scope is refused
  assert.equal((await call(bareBase, "GET", "/partner/v1/handshake", token())).status, 503);
  assert.equal((await call(base, "GET", "/partner/v1/handshake")).status, 401);
  assert.equal((await call(base, "GET", "/partner/v1/handshake", token({}, { key: other.privateKey }))).status, 401);
  assert.equal((await call(base, "GET", "/partner/v1/handshake", token({ aud: "kiorly-dental" }))).status, 401);
  assert.equal((await call(base, "GET", "/partner/v1/handshake", token({ scope: "radiology.partner.book" }))).status, 403);
  const ok = await call(base, "GET", "/partner/v1/handshake", token());
  assert.equal(ok.status, 200); assert.equal(ok.body.contract, "kiorly.partner-handshake.v1"); assert.equal(ok.body.product, "RADIOLOGY"); assert.equal(ok.body.clientId, CLIENT);
  assert.deepEqual(ok.body.scopes, ["radiology.partner.book", "radiology.partner.read"]); assert.equal(ok.body.organisation, undefined);
  await flags(false);
  assert.deepEqual((await call(base, "GET", `/partner/v1/handshake?orgRef=${S.orgId}`, token())).body.organisation, { reachable: false }, "partner API off for this centre");
  await flags(true);
  const on = await call(base, "GET", `/partner/v1/handshake?orgRef=${S.orgId}`, token());
  assert.deepEqual(on.body.organisation, { reachable: true }); assert.ok(!JSON.stringify(on.body).includes(S.orgId), "no centre id or name in the answer");
  assert.deepEqual((await call(base, "GET", "/partner/v1/handshake?orgRef=nope", token())).body.organisation, { reachable: false });
});
