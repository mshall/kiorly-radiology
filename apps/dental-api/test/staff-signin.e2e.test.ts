// Staff sign-in through Kiorex Passport for Kiorly Dental (4 Dec 2026), over HTTP against a fake Passport (discovery, JWKS, token endpoint, real RSA key).
// Invite by phone and role -> first Passport sign-in with that VERIFIED phone binds the subject -> later sign-ins by subject -> revoke ends access.
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { generateKeyPairSync, sign as signRaw, randomBytes } from "node:crypto";
import { createWorld, buildSite, who, type World } from "./helpers.ts";
import { staffSignIn } from "../src/staff-signin.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "kd1", alg: "RS256", use: "sig" };
let pp: Server, ISS = "", w: World, orgId = "";
let next: Record<string, unknown> = {}; const nonce = "nonce-1";
const b64u = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const idToken = (c: Record<string, unknown>) => { const h = b64u({ alg: "RS256", kid: "kd1" }), p = b64u(c); return `${h}.${p}.${signRaw("RSA-SHA256", Buffer.from(`${h}.${p}`), privateKey).toString("base64url")}`; };
const claims = (x: Record<string, unknown> = {}) => ({ iss: ISS, aud: "kiorly-dental-web", sub: "pp_dr_1", exp: Math.floor(Date.now() / 1000) + 300, iat: Math.floor(Date.now() / 1000), nonce, phone_number: "+201000000777", phone_number_verified: true, name: "Dr Synthetic", ...x });
const signIn = (extra: Record<string, unknown> = {}) => w.call(undefined, "POST", "/v1/auth/passport", { code: "code-12345678", codeVerifier: randomBytes(32).toString("base64url"), redirectUri: "http://127.0.0.1/app/", nonce, ...extra }, { noKey: true });

before(async () => {
  pp = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/.well-known/openid-configuration") return void res.end(JSON.stringify({ authorization_endpoint: `${ISS}/auth`, token_endpoint: `${ISS}/token`, jwks_uri: `${ISS}/jwks` }));
    if (req.url === "/jwks") return void res.end(JSON.stringify({ keys: [jwk] }));
    if (req.url === "/token") return void res.end(JSON.stringify({ id_token: idToken(claims(next)), access_token: "x" }));
    res.statusCode = 404; res.end("{}");
  });
  await new Promise<void>((r) => pp.listen(0, "127.0.0.1", r)); ISS = `http://127.0.0.1:${(pp.address() as AddressInfo).port}`;
  w = await createWorld({}, (db, tokens) => ({ devLogin: false, staff: staffSignIn(db, tokens, { KD_PASSPORT_ISSUER: ISS } as NodeJS.ProcessEnv) }));
  orgId = (await buildSite(w, { label: "pp" })).orgId;
});
after(async () => { await w.close(); pp.close(); });

test("the sign-in page learns Passport is available (authorization endpoint, client id) and that test sign-in is off", async () => {
  const r = await w.call(undefined, "GET", "/v1/auth/config");
  assert.equal(r.status, 200); assert.deepEqual(r.body, { passport: { enabled: true, issuer: ISS, clientId: "kiorly-dental-web", authorizationEndpoint: `${ISS}/auth` }, devLogin: false });
});

test("not invited: 403 NOT_STAFF; invited phone signs in once (binds), then by subject; the session works; revoked: 403; only an admin manages staff", async () => {
  next = {};
  assert.equal((await signIn()).body.code, "NOT_STAFF");
  const adm = who.admin(orgId), dr = who.dentist(orgId);
  assert.equal((await w.call(dr, "POST", "/v1/staff", { phone: "01000000777", role: "dentist" })).status, 403); // not an admin
  assert.equal((await w.call(adm, "POST", "/v1/staff", { phone: "12", role: "dentist" })).body.code, "BAD_REQUEST");
  const inv = await w.call(adm, "POST", "/v1/staff", { phone: "01000000777", role: "dentist", displayName: "Dr Synthetic" });
  assert.equal(inv.status, 200); assert.equal(inv.body.phone, "+201000000777"); assert.equal(inv.body.status, "INVITED");
  next = { phone_number_verified: false };
  assert.equal((await signIn()).body.code, "NOT_STAFF"); // an unverified phone never binds
  next = {};
  const first = await signIn(); assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.orgId, orgId); assert.equal(first.body.role, "dentist");
  const me = await w.call(first.body.token, "GET", "/v1/patients"); assert.equal(me.status, 200); // the product session works
  next = { phone_number: "+201999999999" };
  assert.equal((await signIn()).status, 200); // bound: the subject signs in even if the phone changed at Passport
  const list = (await w.call(adm, "GET", "/v1/staff")).body.staff; assert.equal(list.length, 1); assert.equal(list[0].status, "ACTIVE"); assert.equal(list[0].linked, true);
  assert.equal((await w.call(adm, "POST", `/v1/staff/${list[0].id}/revoke`, {})).body.status, "REVOKED");
  assert.equal((await signIn()).body.code, "NOT_STAFF");
});

test("a Passport token for another client, issuer or with a wrong nonce is refused (401)", async () => {
  for (const x of [{ aud: "kiorly-radiology-web" }, { iss: "http://evil.invalid" }, { nonce: "other" }]) { next = x; const r = await signIn(); assert.equal(r.status, 401, JSON.stringify(x)); }
  next = {};
});

test("invited at two practices: the person picks one with the signed ticket (the Passport code is used once); a forged ticket is refused", async () => {
  next = { sub: "pp_multi", phone_number: "+201000000555" };
  const org2 = (await buildSite(w, { label: "pp2" })).orgId;
  for (const o of [orgId, org2]) assert.equal((await w.call(who.admin(o), "POST", "/v1/staff", { phone: "+201000000555", role: "frontdesk" })).status, 200);
  const r = await signIn(); assert.equal(r.status, 409); assert.equal(r.body.code, "ORG_CHOICE_REQUIRED");
  assert.deepEqual(r.body.orgs.map((o: { id: string }) => o.id).sort(), [orgId, org2].sort()); assert.ok(r.body.ticket);
  const pick = await w.call(undefined, "POST", "/v1/auth/passport", { ticket: r.body.ticket, orgId: org2 }, { noKey: true });
  assert.equal(pick.status, 200, JSON.stringify(pick.body)); assert.equal(pick.body.orgId, org2); assert.equal(pick.body.role, "frontdesk");
  assert.equal((await w.call(undefined, "POST", "/v1/auth/passport", { ticket: `${r.body.ticket}x`, orgId: org2 }, { noKey: true })).status, 401);
  next = {};
});
