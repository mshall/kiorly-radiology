// Staff sign-in through Kiorly Passport for Kiorly Radiology (4 Dec 2026), over HTTP against a fake Passport (discovery, JWKS, token endpoint, real RSA key).
// Invite by phone and role -> first Passport sign-in with that VERIFIED phone binds the subject -> later sign-ins by subject -> revoke ends access.
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { generateKeyPairSync, sign as signRaw, randomBytes } from "node:crypto";
import { createWorld, buildSite, who, type World } from "./helpers.ts";
import { buildServer } from "../src/http.ts";
import { staffSignIn } from "../src/staff-signin.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "rm1", alg: "RS256", use: "sig" };
let pp: Server, srv: Server, ISS = "", base = "", w: World, orgId = "";
let next: Record<string, unknown> = {}; const nonce = "nonce-1";
const b64u = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const idToken = (c: Record<string, unknown>) => { const h = b64u({ alg: "RS256", kid: "rm1" }), p = b64u(c); return `${h}.${p}.${signRaw("RSA-SHA256", Buffer.from(`${h}.${p}`), privateKey).toString("base64url")}`; };
const claims = (x: Record<string, unknown> = {}) => ({ iss: ISS, aud: "kiorly-radiology-web", sub: "pp_rad_1", exp: Math.floor(Date.now() / 1000) + 300, iat: Math.floor(Date.now() / 1000), nonce, phone_number: "+201000000888", phone_number_verified: true, name: "Dr Synthetic", kx_orgs: [{ org_id: "pp_org_rad", role_hint: "radiologist", products: ["radiology"] }, { org_id: "pp_org_clinic", role_hint: "doctor", products: ["clinic"] }], ...x });
const call = async (token: string | null, method: string, path: string, body?: unknown) => {
  const res = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
};
const tok = (p: ReturnType<typeof who.admin>) => w.tokens.sign(p, 600);
const signIn = () => call(null, "POST", "/v1/auth/passport", { code: "code-12345678", codeVerifier: randomBytes(32).toString("base64url"), redirectUri: "http://127.0.0.1/app/", nonce });

before(async () => {
  pp = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/.well-known/openid-configuration") return void res.end(JSON.stringify({ authorization_endpoint: `${ISS}/auth`, token_endpoint: `${ISS}/token`, jwks_uri: `${ISS}/jwks` }));
    if (req.url === "/jwks") return void res.end(JSON.stringify({ keys: [jwk] }));
    if (req.url === "/token") return void res.end(JSON.stringify({ id_token: idToken(claims(next)), access_token: "x" }));
    res.statusCode = 404; res.end("{}");
  });
  await new Promise<void>((r) => pp.listen(0, "127.0.0.1", r)); ISS = `http://127.0.0.1:${(pp.address() as AddressInfo).port}`;
  w = await createWorld();
  srv = buildServer(w.app, w.tokens, { devLogin: false, staff: staffSignIn(w.db, w.tokens, { RM_PASSPORT_ISSUER: ISS } as NodeJS.ProcessEnv) });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r)); base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  orgId = (await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "pp" })).orgId;
});
after(async () => { await new Promise((r) => srv.close(r)); pp.close(); await w.close(); });

test("the sign-in page learns Passport is available (authorization endpoint, client id) and that test sign-in is off", async () => {
  const r = await call(null, "GET", "/v1/auth/config");
  assert.equal(r.status, 200); assert.deepEqual(r.body, { passport: { enabled: true, issuer: ISS, clientId: "kiorly-radiology-web", authorizationEndpoint: `${ISS}/auth` }, mobileClientId: "kiorly", devLogin: false, i18n: { fr: false, es: false } }); // fr/es flags default OFF
});

test("not invited: 403 NOT_STAFF; invited phone signs in once (binds), then by subject; no verified credential is granted; revoked: 403; only an admin manages staff", async () => {
  next = {};
  assert.equal((await signIn()).body.error, "NOT_STAFF");
  const adm = tok(who.admin(orgId)), rc = tok(who.reception(orgId));
  assert.equal((await call(rc, "POST", "/v1/staff", { phone: "01000000888", role: "radiologist" })).status, 403);
  assert.equal((await call(adm, "POST", "/v1/staff", { phone: "12", role: "radiologist" })).status, 400);
  assert.equal((await call(adm, "POST", "/v1/staff", { phone: "01000000888", role: "owner" })).status, 400);
  const inv = await call(adm, "POST", "/v1/staff", { phone: "01000000888", role: "radiologist", displayName: "Dr Synthetic" });
  assert.equal(inv.status, 200, JSON.stringify(inv.body)); assert.equal(inv.body.phone, "+201000000888"); assert.equal(inv.body.status, "INVITED");
  next = { phone_number_verified: false };
  assert.equal((await signIn()).body.error, "NOT_STAFF"); // an unverified phone never binds
  next = {};
  const first = await signIn(); assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.orgId, orgId); assert.equal(first.body.role, "radiologist"); assert.equal(first.body.expiresIn, 3600);
  assert.deepEqual(first.body.passportOrgs, [{ orgId: "pp_org_rad", roleHint: "radiologist" }]); // product radiology only; hints, not access
  const p = w.tokens.verify(first.body.token) as any;
  assert.equal(p.clinicalRole, "RADIOLOGIST"); assert.equal(p.credentialStatus, undefined); // fail-safe: cannot sign reports until credentials are verified
  next = { phone_number: "+201999999999" };
  assert.equal((await signIn()).status, 200); // bound: the subject signs in even if the phone changed at Passport
  const list = (await call(adm, "GET", "/v1/staff")).body.staff; assert.equal(list.length, 1); assert.equal(list[0].status, "ACTIVE"); assert.equal(list[0].linked, true);
  assert.equal((await call(adm, "POST", `/v1/staff/${list[0].id}/revoke`, {})).body.status, "REVOKED");
  assert.equal((await signIn()).body.error, "NOT_STAFF");
});

test("a Passport token for another client, issuer or with a wrong nonce is refused (401)", async () => {
  for (const x of [{ aud: "kiorly-dental-web" }, { iss: "http://evil.invalid" }, { nonce: "other" }]) { next = x; const r = await signIn(); assert.equal(r.status, 401, JSON.stringify(x)); }
  next = {};
});

test("invited at two centres: the person picks one with the signed ticket (the Passport code is used once); a forged ticket is refused", async () => {
  next = { sub: "pp_multi", phone_number: "+201000000555" };
  const org2 = (await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "pp2" })).orgId;
  for (const o of [orgId, org2]) assert.equal((await call(tok(who.admin(o)), "POST", "/v1/staff", { phone: "+201000000555", role: "reception" })).status, 200);
  const r = await signIn(); assert.equal(r.status, 409); assert.equal(r.body.error, "ORG_CHOICE_REQUIRED");
  assert.deepEqual(r.body.orgs.map((o: { id: string }) => o.id).sort(), [orgId, org2].sort()); assert.ok(r.body.ticket);
  const pick = await call(null, "POST", "/v1/auth/passport", { ticket: r.body.ticket, orgId: org2 });
  assert.equal(pick.status, 200, JSON.stringify(pick.body)); assert.equal(pick.body.orgId, org2); assert.equal(pick.body.role, "reception");
  assert.equal((await call(null, "POST", "/v1/auth/passport", { ticket: `${r.body.ticket}x`, orgId: org2 })).status, 401);
  next = {};
});

test("staff app (shared Passport client kiorly, KVF staffAccess): an invited radiologist signs in with the app's ID token and nonce; audiences never mix", async () => {
  const adm = who.admin(orgId);
  assert.equal((await call(tok(adm), "POST", "/v1/staff", { phone: "01000000444", role: "radiologist" })).status, 200);
  const appNonce = "app-nonce-12345";
  const appTok = idToken(claims({ aud: "kiorly", sub: "pp_app_rad", phone_number: "+201000000444", nonce: appNonce }));
  const ok = await call(null, "POST", "/v1/auth/passport", { client: "mobile", idToken: appTok, nonce: appNonce }); assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal(ok.body.role, "radiologist");
  const p = w.tokens.verify(ok.body.token) as any; assert.equal(p.credentialStatus, undefined, "no credential in the session: the register decides signing");
  assert.equal((await call(null, "POST", "/v1/auth/passport", { client: "mobile", idToken: idToken(claims({ sub: "pp_app_rad", nonce: appNonce })), nonce: appNonce })).status, 401, "a web-client token on the mobile path");
  assert.equal((await call(null, "POST", "/v1/auth/passport", { client: "mobile", idToken: appTok })).status, 400, "the nonce is required");
});
