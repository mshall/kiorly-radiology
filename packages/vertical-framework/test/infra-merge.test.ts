// S24 merge (KVF 1.4): the staff-link access flow, the audit-chain storage adapter and the transactional outbox emit that Dental and Radiology each
// carried. Pure tests over small in-memory SQL fakes that answer exactly the statements these modules send; the products' own suites run them on PostgreSQL.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { generateKeyPairSync, sign as signRaw, randomBytes } from "node:crypto";
import { auditChain } from "@kiorly/engines";
import { staffAccess, SqlAuditChainStore, verifyAuditChainWith, sealAuditChainWith, emitOutboxEvent, contractPortFrom, VERTICAL_AGGREGATES, DomainError } from "../src/index.ts";
import type { SqlClient, SqlDb } from "../src/index.ts";

type Row = Record<string, any>;
const res = (rows: Row[]) => ({ rows, rowCount: rows.length });

// ---------------------------------------------------------------------------------------------------------------- staff access over a fake Passport
const ISS = "https://passport.example.test";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
const b64u = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const idToken = (c: Row) => { const h = b64u({ alg: "RS256", kid: "k1" }), p = b64u(c); return `${h}.${p}.${signRaw("RSA-SHA256", Buffer.from(`${h}.${p}`), privateKey).toString("base64url")}`; };
const NOW = 1_800_000_000_000, sec = Math.floor(NOW / 1000);
let next: Row = {};
const claims = (x: Row = {}) => ({ iss: ISS, aud: "kiorly-dental-web", sub: "pp_1", exp: sec + 300, iat: sec, nonce: "n-12345678", phone_number: "+201000000777", phone_number_verified: true, name: "Dr Synthetic", kx_orgs: [{ org_id: "pp_o", role_hint: "front_desk", products: ["dental"] }], ...x });
const fakeFetch = (async (url: string) => {
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
  if (url === `${ISS}/.well-known/openid-configuration`) return json({ authorization_endpoint: `${ISS}/auth`, token_endpoint: `${ISS}/token`, jwks_uri: `${ISS}/jwks` });
  if (url === `${ISS}/jwks`) return json({ keys: [jwk] });
  if (url === `${ISS}/token`) return json({ id_token: idToken(claims(next)), access_token: "x" });
  return new Response("{}", { status: 404 });
}) as typeof fetch;

/** staff_links and organizations in memory, answering the statements staff-access sends. */
function staffDb() {
  const links: Row[] = []; const orgs: Row[] = [{ id: "org_a", name: "Alpha" }, { id: "org_b", name: "Beta" }];
  const c: SqlClient = { async query(sql: string, p: unknown[] = []) {
    if (sql.startsWith("select org_id, id, role, status, passport_sub")) return res(links.filter((l) => l.status !== "REVOKED" && (l.passport_sub === p[0] || (l.status === "INVITED" && l.phone === p[1]))));
    if (sql.startsWith("select id, name from organizations")) return res(orgs.filter((o) => (p[0] as string[]).includes(o.id)));
    if (sql.startsWith("update staff_links set passport_sub")) { const l = links.find((x) => x.org_id === p[0] && x.id === p[1] && x.status === "INVITED"); if (l) Object.assign(l, { passport_sub: p[2], status: "ACTIVE", display_name: l.display_name ?? p[3] }); return res(l ? [l] : []); }
    if (sql.startsWith("update staff_links set last_sign_in_at")) return res([]);
    if (sql.startsWith("select name from organizations")) return res(orgs.filter((o) => o.id === p[0]));
    if (sql.startsWith("select * from staff_links")) return res(links.filter((l) => l.org_id === p[0] && l.status !== "REVOKED"));
    if (sql.startsWith("insert into staff_links")) { const r = { org_id: p[0], id: p[1], role: p[2], phone: p[3], display_name: p[4], status: "INVITED", invited_by: p[5], passport_sub: null }; links.push(r); return res([r]); }
    if (sql.startsWith("select passport_sub from staff_links")) return res(links.filter((l) => l.org_id === p[0] && l.id === p[1] && l.status !== "REVOKED"));
    if (sql.startsWith("update staff_links set status = 'REVOKED'")) { const l = links.find((x) => x.org_id === p[0] && x.id === p[1])!; l.status = "REVOKED"; return res([l]); }
    throw new Error(`unexpected SQL: ${sql}`);
  } };
  const db: SqlDb<SqlClient> = { tenant: (_o, fn) => fn(c), system: (fn) => fn(c) };
  return { db, links };
}
type P = { orgId: string; userId: string; permissions: string[] };
const access = (db: SqlDb<SqlClient>, mobile: string | null = "kiorly") => staffAccess<P, SqlClient>(db, {
  product: "dental", issuer: ISS, webClientId: "kiorly-dental-web", mobileClientId: mobile, tokenSecret: "t".repeat(40), roles: ["dentist", "frontdesk", "admin"], passportRoleMap: { front_desk: "frontdesk" },
  adminPermission: "dental.admin", session: (l, s) => `tok:${l.orgId}:${l.role}:${l.userId}:${s}`, badInputCode: "BAD_REQUEST", placeNoun: "practice", who: (p) => p,
}, { fetch: fakeFetch, now: () => NOW });
const adminA: P = { orgId: "org_a", userId: "adm", permissions: ["dental.admin"] };
const code = { code: "code-12345678", codeVerifier: randomBytes(32).toString("base64url"), redirectUri: "http://127.0.0.1/app/", nonce: "n-12345678" };

test("staff access: invite by phone, first verified sign-in binds, then by subject; hints mapped; revoke ends it; admin only; own access kept", async () => {
  const { db, links } = staffDb(); const a = access(db); next = {};
  await assert.rejects(a.signIn(code), (e: DomainError) => e.code === "NOT_STAFF" && /practice/.test(e.message));
  await assert.rejects(a.invite({ ...adminA, permissions: [] }, { phone: "01000000777", role: "dentist" }), (e: DomainError) => e.code === "FORBIDDEN");
  await assert.rejects(a.invite(adminA, { phone: "12", role: "dentist" }), (e: DomainError) => e.code === "BAD_REQUEST");
  await assert.rejects(a.invite(adminA, { phone: "01000000777", role: "pilot" }), /Choose a role/);
  const inv = await a.invite(adminA, { phone: "01000000777", role: "dentist" }); assert.equal(inv.phone, "+201000000777"); assert.equal(inv.status, "INVITED");
  next = { phone_number_verified: false }; await assert.rejects(a.signIn(code), (e: DomainError) => e.code === "NOT_STAFF");
  next = {}; const s = await a.signIn(code);
  assert.equal(s.token, "tok:org_a:dentist:pp:pp_1:3600"); assert.equal(s.orgName, "Alpha"); assert.deepEqual(s.passportOrgs, [{ orgId: "pp_o", roleHint: "frontdesk" }]);
  assert.equal(links[0]!.status, "ACTIVE"); next = { phone_number: "+201999999999" }; assert.equal((await a.signIn(code)).orgId, "org_a", "bound: the subject signs in");
  await assert.rejects(a.revoke({ ...adminA, userId: "pp:pp_1" }, inv.id), /your own access/);
  await a.revoke(adminA, inv.id); next = {}; await assert.rejects(a.signIn(code), (e: DomainError) => e.code === "NOT_STAFF");
  assert.equal((await a.list(adminA)).staff.length, 0);
});
test("staff access: two organisations need a choice (signed ticket in details); the staff app uses its own audience and needs the nonce; off with none", async () => {
  const { db } = staffDb(); const a = access(db);
  for (const o of ["org_a", "org_b"]) await a.invite({ ...adminA, orgId: o }, { phone: "+201000000555", role: "frontdesk" });
  next = { sub: "pp_m", phone_number: "+201000000555" };
  const err = await a.signIn(code).catch((e) => e) as DomainError; assert.equal(err.code, "ORG_CHOICE_REQUIRED"); assert.deepEqual((err.details!.orgs as Row[]).map((o) => o.id), ["org_a", "org_b"]);
  const pick = await a.signIn({ ticket: err.details!.ticket as string, orgId: "org_b" }); assert.equal(pick.orgId, "org_b"); assert.equal(pick.role, "frontdesk");
  const appTok = idToken(claims({ aud: "kiorly", sub: "pp_m", phone_number: "+201000000555", nonce: "app-nonce-1" }));
  await assert.rejects(a.signIn({ client: "mobile", idToken: appTok }), /nonce/);
  await assert.rejects(a.signIn({ client: "mobile", idToken: idToken(claims({ sub: "pp_m", nonce: "app-nonce-1" })), nonce: "app-nonce-1" }), /audience/i);
  const app = await a.signIn({ client: "mobile", idToken: appTok, nonce: "app-nonce-1", orgId: "org_a" }); assert.equal(app.orgId, "org_a");
  await assert.rejects(a.signIn({ client: "desktop" }), /web or mobile/);
  const off = access(db, "none"); assert.equal("mobileClientId" in (await off.config(false)), false); await assert.rejects(off.signIn({ client: "mobile", idToken: appTok, nonce: "app-nonce-1" }), /not enabled/);
  assert.deepEqual(await a.config(true), { passport: { enabled: true, issuer: ISS, clientId: "kiorly-dental-web", authorizationEndpoint: `${ISS}/auth` }, mobileClientId: "kiorly", devLogin: true });
});

// ---------------------------------------------------------------------------------------------------------------- audit chain store with the real engine
function auditDb() {
  const log: Row[] = []; const seals: Row[] = [];
  const cmp = (r: Row, at: Date, id: string) => (r.at.getTime() - at.getTime()) || (Number(r.id) - Number(id));
  const c: SqlClient = { async query(sql: string, p: unknown[] = []) {
    if (sql.startsWith("select * from audit_chain_seals") && sql.includes("desc limit 1")) return res(seals.filter((s) => s.org_id === p[0]).sort((a, b) => b.seq - a.seq).slice(0, 1));
    if (sql.startsWith("select * from audit_chain_seals")) return res(seals.filter((s) => s.org_id === p[0]).sort((a, b) => a.seq - b.seq));
    if (sql.startsWith("select id::text")) return res(log.filter((r) => r.org_id === p[0] && (p[1] === null || cmp(r, p[1] as Date, p[2] as string) > 0) && (p[3] === null || cmp(r, p[3] as Date, p[4] as string) <= 0)).sort((a, b) => cmp(a, b.at, b.id)).map((r) => ({ ...r, id: String(r.id) })));
    if (sql.startsWith("insert into audit_chain_seals")) { if (seals.some((s) => s.org_id === p[0] && s.seq === p[1])) return res([]); const s = { org_id: p[0], seq: p[1], up_to_at: p[2], up_to_id: p[3], row_count: p[4], chain_hash: p[5], prev_chain_hash: p[6], sealed_by: p[7] }; seals.push(s); return res([s]); }
    throw new Error(`unexpected SQL: ${sql}`);
  } };
  return { c, log, seals };
}
test("audit chain: the shared adapter seals with the real engine, verifies, catches tampering, and never seals a broken row chain", async () => {
  const { c, log, seals } = auditDb(); const t0 = Date.now() - 3_600_000;
  for (let i = 1; i <= 5; i++) log.push({ id: i, org_id: "o1", actor: "u1", action: "X", entity: "e", entity_id: `e${i}`, detail: { n: i }, at: new Date(t0 + i * 1000) });
  const ok = async () => true;
  const sealed = await sealAuditChainWith(auditChain as never, ok, c, "o1", "u1") as { sealed: boolean; rows: number };
  assert.equal(sealed.sealed, true); assert.equal(sealed.rows, 5); assert.equal(seals[0]!.sealed_by, "u1");
  assert.equal((await verifyAuditChainWith(auditChain as never, ok, c, "o1")).ok, true);
  log[2]!.detail = { n: 99 };
  const bad = await verifyAuditChainWith(auditChain as never, ok, c, "o1"); assert.equal(bad.ok, false);
  await assert.rejects(sealAuditChainWith(auditChain as never, ok, c, "o1", "u1"), (e: DomainError) => e.code === "AUDIT_CHAIN_BROKEN");
  log[2]!.detail = { n: 3 };
  await assert.rejects(sealAuditChainWith(auditChain as never, async () => false, c, "o1", "u1"), /ROW_CHAIN/);
  const store: auditChain.AuditStore = new SqlAuditChainStore(c, "x"); void store; // the adapter has the engine's AuditStore shape (typechecked)
});

// ---------------------------------------------------------------------------------------------------------------- outbox emit with contracts 1.56.0
const contracts = createRequire(import.meta.url)("@kiorly/contracts");
test("outbox emit: strict contract check, queued only when connected and routed, local otherwise, idempotent insert, no SQL injection through the conflict target", async () => {
  const rows: unknown[][] = []; let kiorex = "CONNECTED";
  const c: SqlClient = { async query(sql: string, p: unknown[] = []) { if (sql.startsWith("select kiorex")) return res([{ kiorex }]); if (sql.startsWith("insert into outbox")) { rows.push([sql, ...p]); return res([]); } throw new Error(sql); } };
  const port = contractPortFrom(contracts);
  const ev = { eventId: "ev1", name: "FormSubmitted", occurredAt: "2027-03-01T08:00:00.000Z", tenantId: "org_1", idempotencyKey: "form:s1", payload: { submissionId: "s1", product: "DENTAL", orgRef: "org_1", templateRef: "tpl", templateVersion: 1, kind: "INTAKE", channel: "KIOSK", patientRef: "pt_1", answersSha256: "a".repeat(64), submittedAt: "2027-03-01T08:00:00.000Z" } };
  const o = { aggregates: VERTICAL_AGGREGATES, contract: port, routed: new Set(["FormSubmitted"]), strict: true };
  assert.equal(await emitOutboxEvent(c, ev, o), "PENDING");
  kiorex = "STANDALONE"; assert.equal(await emitOutboxEvent(c, ev, o), "LOCAL_ONLY");
  kiorex = "CONNECTED"; assert.equal(await emitOutboxEvent(c, ev, { ...o, routed: new Set() }), "LOCAL_ONLY");
  assert.equal(await emitOutboxEvent(c, ev, { ...o, keepLocal: () => true }), "LOCAL_ONLY");
  assert.match(String(rows[0]![0]), /on conflict \(org_id, idempotency_key\) do nothing/); assert.deepEqual(rows[0]!.slice(1, 3), ["org_1", "form:s1"]);
  await assert.rejects(emitOutboxEvent(c, { ...ev, payload: { ...ev.payload, answersSha256: "nope" } }, o), /CONTRACT_INVALID FormSubmitted/);
  await assert.rejects(emitOutboxEvent(c, ev, { ...o, conflictTarget: "id); drop table outbox; --" }), /column names/);
  assert.equal(await emitOutboxEvent(c, ev, { ...o, strict: false, conflictTarget: "idempotency_key" }), "PENDING"); assert.match(String(rows.at(-1)![0]), /on conflict \(idempotency_key\)/);
  assert.deepEqual(port.dataFields("NoSuchEvent"), null);
});
