import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as signRaw, randomBytes } from "node:crypto";
import { choiceTicket, normalizePhone, orgsForProduct, passportSignIn, pickStaffLink, pkceChallenge, type StaffLinkRow } from "../src/passport-signin.ts";

// Staff sign-in through Kiorly Passport (4 Dec 2026): a fake Passport (discovery, JWKS, token endpoint) with a real RSA key; every rejection is tested.
const ISS = "https://passport.example.test", CLIENT = "kiorly-dental-web";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
const b64u = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
function idToken(claims: Record<string, unknown>, o: { kid?: string; alg?: string; key?: typeof privateKey } = {}) {
  const h = b64u({ alg: o.alg ?? "RS256", kid: o.kid ?? "k1", typ: "JWT" }), p = b64u(claims);
  return `${h}.${p}.${signRaw("RSA-SHA256", Buffer.from(`${h}.${p}`), o.key ?? privateKey).toString("base64url")}`;
}
const NOW = 1_800_000_000_000; const sec = Math.floor(NOW / 1000);
const good = (x: Record<string, unknown> = {}) => ({ iss: ISS, aud: CLIENT, sub: "pp_sub_1", exp: sec + 300, iat: sec, nonce: "n-1", phone_number: "+201000000123", phone_number_verified: true, name: "Dr Synthetic", ...x });
function fakePassport(tokenAnswer: () => { status: number; body: unknown }) {
  const calls: { url: string; body?: string }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? String(init.body) : undefined });
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (url === `${ISS}/.well-known/openid-configuration`) return json(200, { authorization_endpoint: `${ISS}/auth`, token_endpoint: `${ISS}/token`, jwks_uri: `${ISS}/jwks` });
    if (url === `${ISS}/jwks`) return json(200, { keys: [jwk] });
    if (url === `${ISS}/token`) { const a = tokenAnswer(); return json(a.status, a.body); }
    return json(404, {});
  }) as typeof fetch;
  return { f, calls };
}
const verifier = randomBytes(32).toString("base64url");

test("public config: unconfigured or unreachable Passport is reported as unavailable (never throws); configured gives the authorization endpoint", async () => {
  assert.deepEqual(await passportSignIn(null).publicConfig(), { enabled: false, reason: "NOT_CONFIGURED" });
  const down = passportSignIn({ issuer: ISS, clientId: CLIENT }, { fetch: (async () => { throw new Error("down"); }) as typeof fetch });
  assert.deepEqual(await down.publicConfig(), { enabled: false, reason: "UNAVAILABLE" });
  const { f } = fakePassport(() => ({ status: 200, body: {} }));
  assert.deepEqual(await passportSignIn({ issuer: ISS, clientId: CLIENT }, { fetch: f }).publicConfig(), { enabled: true, issuer: ISS, clientId: CLIENT, authorizationEndpoint: `${ISS}/auth` });
});

test("exchange: code + PKCE verifier sent to the token endpoint as a public client; the ID token is verified and the identity returned", async () => {
  const { f, calls } = fakePassport(() => ({ status: 200, body: { id_token: idToken(good()), access_token: "x" } }));
  const id = await passportSignIn({ issuer: ISS, clientId: CLIENT }, { fetch: f, now: () => NOW }).exchange({ code: "code-abcdefgh", codeVerifier: verifier, redirectUri: "https://dental.example.test/app/", nonce: "n-1" });
  assert.deepEqual(id, { sub: "pp_sub_1", phone: "+201000000123", phoneVerified: true, name: "Dr Synthetic", email: null });
  const tokenCall = calls.find((c) => c.url === `${ISS}/token`)!; const form = new URLSearchParams(tokenCall.body);
  assert.deepEqual(Object.fromEntries(form), { grant_type: "authorization_code", code: "code-abcdefgh", redirect_uri: "https://dental.example.test/app/", client_id: CLIENT, code_verifier: verifier });
});

test("the ID token is refused for: wrong issuer, wrong audience, expired, wrong nonce, unknown key, bad signature, alg none, no subject", async () => {
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  const cases: [string, string][] = [
    ["issuer", idToken(good({ iss: "https://evil.example.test" }))], ["audience", idToken(good({ aud: "kiorly-radiology-web" }))],
    ["expired", idToken(good({ exp: sec - 3600 }))], ["nonce", idToken(good({ nonce: "other" }))], ["unknown key", idToken(good(), { kid: "nope" })],
    ["signature", idToken(good(), { key: other })], ["algorithm", idToken(good(), { alg: "none" })], ["no subject", idToken(good({ sub: "" }))],
  ];
  for (const [why, tok] of cases) {
    const { f } = fakePassport(() => ({ status: 200, body: { id_token: tok } }));
    await assert.rejects(passportSignIn({ issuer: ISS, clientId: CLIENT }, { fetch: f, now: () => NOW }).exchange({ code: "code-abcdefgh", codeVerifier: verifier, redirectUri: "https://x.example.test/app/", nonce: "n-1" }),
      (e: Error & { code?: string }) => e.code === "UNAUTHENTICATED" && e.message.includes(why), why);
  }
  const { f } = fakePassport(() => ({ status: 400, body: { error: "invalid_grant" } }));
  await assert.rejects(passportSignIn({ issuer: ISS, clientId: CLIENT }, { fetch: f, now: () => NOW }).exchange({ code: "code-abcdefgh", codeVerifier: verifier, redirectUri: "https://x.example.test/app/" }), /invalid_grant/);
  await assert.rejects(passportSignIn(null).exchange({ code: "code-abcdefgh", codeVerifier: verifier, redirectUri: "https://x.example.test/app/" }), (e: Error & { code?: string }) => e.code === "PASSPORT_NOT_CONFIGURED");
});

test("staff link choice: active link by subject; first sign-in only through an invitation for the same VERIFIED phone; several organisations must be chosen", () => {
  const id = { sub: "pp_sub_1", phone: "+201000000123", phoneVerified: true, name: null, email: null };
  const row = (o: Partial<StaffLinkRow>): StaffLinkRow => ({ org_id: "org_a", role: "dentist", status: "ACTIVE", passport_sub: null, phone: null, display_name: null, ...o });
  assert.deepEqual(pickStaffLink([row({ passport_sub: "pp_sub_1" })], id), { link: row({ passport_sub: "pp_sub_1" }), bind: false });
  assert.deepEqual(pickStaffLink([row({ status: "INVITED", phone: "+201000000123" })], id), { link: row({ status: "INVITED", phone: "+201000000123" }), bind: true });
  assert.equal(pickStaffLink([row({ status: "INVITED", phone: "+201000000123" })], { ...id, phoneVerified: false }), null); // unverified phone never links
  assert.equal(pickStaffLink([row({ status: "REVOKED", passport_sub: "pp_sub_1" })], id), null);
  assert.equal(pickStaffLink([row({ passport_sub: "someone_else" })], id), null);
  assert.deepEqual(pickStaffLink([row({ passport_sub: "pp_sub_1" }), row({ org_id: "org_b", passport_sub: "pp_sub_1" })], id), { choose: ["org_a", "org_b"] });
  assert.deepEqual(pickStaffLink([row({ passport_sub: "pp_sub_1" }), row({ org_id: "org_b", passport_sub: "pp_sub_1" })], id, "org_b")?.valueOf(), { link: row({ org_id: "org_b", passport_sub: "pp_sub_1" }), bind: false });
});

test("phone numbers compare in one form; PKCE challenge is the S256 of the verifier", () => {
  assert.equal(normalizePhone("01000000123"), "+201000000123"); assert.equal(normalizePhone("+20 100 000 0123"), "+201000000123");
  assert.equal(normalizePhone("00201000000123"), "+201000000123"); assert.equal(normalizePhone("abc"), null); assert.equal(normalizePhone(null), null);
  assert.equal(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"); // RFC 7636 appendix B
});

test("organisation choice ticket: carries the verified identity for 5 minutes; a forged, altered or expired ticket is refused", () => {
  let t = NOW; const ct = choiceTicket("product-secret", { now: () => t });
  const id = { sub: "pp_sub_1", phone: "+201000000123", phoneVerified: true, name: "Dr Synthetic", email: null };
  const tk = ct.issue(id); assert.deepEqual(ct.read(tk), id);
  assert.throws(() => choiceTicket("other-secret", { now: () => t }).read(tk), /bad choice ticket/);
  const [p, m] = tk.split("."); const forged = Buffer.from(JSON.stringify({ ...id, sub: "someone_else", exp: t + 1e6 })).toString("base64url");
  assert.throws(() => ct.read(`${forged}.${m}`), /bad choice ticket/); assert.throws(() => ct.read(p!), /bad choice ticket/);
  t += 301_000; assert.throws(() => ct.read(tk), /expired/);
});

test("kx_orgs (contracts 1.55.0): the product-typed Passport organisations are read from the verified token; malformed entries are dropped; no claim, no orgs", async () => {
  const kx = [{ org_id: "o_rad", role_hint: "radiologist", products: ["radiology"] }, { org_id: "o_den", role_hint: "dentist", products: ["dental", "clinic"] }, { bad: 1 }];
  const { f } = fakePassport(() => ({ status: 200, body: { id_token: idToken(good({ kx_orgs: kx })) } }));
  const id = await passportSignIn({ issuer: ISS, clientId: CLIENT }, { fetch: f, now: () => NOW }).exchange({ code: "code-abcdefgh", codeVerifier: verifier, redirectUri: "https://x.example.test/app/", nonce: "n-1" });
  assert.deepEqual(orgsForProduct(id, "radiology"), [{ orgId: "o_rad", roleHint: "radiologist", products: ["radiology"] }]);
  assert.deepEqual(orgsForProduct(id, "dental").map((o) => o.orgId), ["o_den"]);
  assert.equal(id.orgs!.length, 2);
  const { f: f2 } = fakePassport(() => ({ status: 200, body: { id_token: idToken(good()) } }));
  const plain = await passportSignIn({ issuer: ISS, clientId: CLIENT }, { fetch: f2, now: () => NOW }).exchange({ code: "code-abcdefgh", codeVerifier: verifier, redirectUri: "https://x.example.test/app/", nonce: "n-1" });
  assert.equal(plain.orgs, undefined); assert.deepEqual(orgsForProduct(plain, "radiology"), []);
});
