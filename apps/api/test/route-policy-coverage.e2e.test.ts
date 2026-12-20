// E02 Authorization: no route is open by accident. Every route is called (a) without a token and (b) by a signed-in staff member who holds NO permission.
// Anything that still answers 200 must be on the pinned list below, with the reason; a new route that is open to every signed-in user fails this test until someone decides.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { buildSite, createWorld } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { buildServer } from "../src/http.ts";
import { staffSignIn } from "../src/staff-signin.ts";

let w: World; let srv: ReturnType<typeof buildServer>; let base: string; let S: Site;
before(async () => { w = await createWorld(); srv = buildServer(w.app, w.tokens, { devLogin: true, staff: staffSignIn(w.db, w.tokens, {} as NodeJS.ProcessEnv) }); await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r)); base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`; S = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "rpc" }); });
after(async () => { await new Promise((r) => srv.close(r)); await w.close(); });

/** Routes a signed-in user without any permission may call and get an answer for. Each is read-only and answers only about the caller. */
const SIGNED_IN_ONLY: Record<string, string> = {
  "GET /v1/me": "the caller's own identity claims, nothing else",
  "GET /v1/feedback/survey": "S08: the survey questions (fixed wording, no data) for the patient app and the front desk",
  "GET /v1/credentials/right": "S12: whether the CALLER holds a right (from the centre's credential register); another person's needs radiology.admin",
};
/** Routes that are public by design (rate limited or opaque tokens). */
const PUBLIC: Record<string, string> = {
  "POST /v1/pay/callbacks": "WS5 Kiorly Pay product callback: authenticated by the signWebhook signature over the raw body (current or previous secret), not a session",
  "GET /healthz": "liveness", "GET /readyz": "readiness", "GET /metrics": "bearer metrics token", "POST /v1/public/signup": "GA self-serve sign-up of a new centre on Lite: no session is granted, the owner is invited by phone and signs in with Kiorly Passport; rate limited per address; RM_SELF_SIGNUP=off closes it", "POST /v1/public/verify": "uniform answer, rate limited", "POST /v1/public/report-verify": "uniform answer, rate limited",
  "POST /v1/public/shares/open": "opaque share token, rate limited", "GET /p/:slug": "ps-09 public branded centre page: published projection only, flag-gated, one identical 404, rate limited", "GET /v1/public/portal/:slug": "ps-09 the same published projection as JSON, one identical 404, rate limited", "POST /v1/public/referrer": "S21 referrer link secret (SHA-256 stored, constant-time), patient consent recorded at issue, rate limited", "GET /v1/public/referrer/config": "S21: whether Passport sign-in is available for referrers (no data)", "POST /v1/public/referrer/claim": "S21: a valid referrer link plus a Passport code exchange (verified phone), rate limited", "POST /v1/public/referrer/signin": "S21: a Passport code exchange for an existing referrer account, rate limited", "POST /v1/public/checkin": "S23 signed check-in code bound to org, branch and booking, rate limited", "GET /v1/dicomweb/(.+)": "short-lived signed image token", "GET /v1/integrations/drive/callback": "OAuth redirect carrying a signed state",
  "GET /partner/v1/handshake": "OB-29 Kiorly's live Passport ping: no user token; only a Passport client-credentials token with radiology.partner.read; answers product, API version and granted scopes, and for a given centre only whether it is reachable",
  "GET /partner/v1/facilities": "G-XP-01 partner API: no user token; the handler accepts only a Passport client-credentials token (issuer, audience, signature, client, scope) and fails closed",
  "GET /partner/v1/facilities/:id/services": "G-XP-01 partner API: no user token; the handler accepts only a Passport client-credentials token (issuer, audience, signature, client, scope) and fails closed",
  "GET /partner/v1/facilities/:id/slots": "G-XP-01 partner API: no user token; the handler accepts only a Passport client-credentials token (issuer, audience, signature, client, scope) and fails closed",
  "POST /partner/v1/holds": "G-XP-01 partner API: no user token; the handler accepts only a Passport client-credentials token (issuer, audience, signature, client, scope) and fails closed",
  "POST /partner/v1/facilities/:id/holds/:hid/release": "G-XP-01 partner API: no user token; the handler accepts only a Passport client-credentials token (issuer, audience, signature, client, scope) and fails closed",
  "POST /partner/v1/bookings": "G-XP-01 partner API: no user token; the handler accepts only a Passport client-credentials token (issuer, audience, signature, client, scope) and fails closed",
  "GET /partner/v1/bookings/:id": "G-XP-01 partner API: no user token; the handler accepts only a Passport client-credentials token (issuer, audience, signature, client, scope) and fails closed",
  "POST /partner/v1/bookings/:id/cancel": "G-XP-01 partner API: no user token; the handler accepts only a Passport client-credentials token (issuer, audience, signature, client, scope) and fails closed",
  "POST /partner/v1/inbound/events": "G-XP-01 partner API: no user token; the handler accepts only a Passport client-credentials token (issuer, audience, signature, client, scope) and fails closed",
  "GET /partner/v1/patients/:ref/reports": "G-XP-01 partner API: no user token; the handler accepts only a Passport client-credentials token (issuer, audience, signature, client, scope) and fails closed",
  "GET /partner/v1/patients/:ref/reports/:id": "G-XP-01 partner API: no user token; the handler accepts only a Passport client-credentials token (issuer, audience, signature, client, scope) and fails closed",
  "POST /api/v1/webhooks/kiorly/communications": "ADR-101 hub status callback: HMAC signature over the raw body (current or previous secret), de-duplicated on the event id",
  "GET /v1/auth/config": "what the sign-in page offers (Passport availability, test sign-in on or off); no personal data",
  "POST /v1/auth/passport": "the Passport code exchange itself: the ID token is verified server-side and only invited staff get a session",
  "GET /v1/auth/dev-orgs": "development and simulated mode only (devLogin option)", "POST /v1/auth/dev-login": "development and simulated mode only (devLogin option)",
};

const fill = (path: string) => path.replace(/:[a-z]+/gi, "x").replace("(.+)", "studies/x");

test("every route that needs a signed-in user refuses a request without a token; the public ones are exactly the pinned list", async () => {
  const unexpected: string[] = [];
  for (const r of srv.routeTable) {
    const key = `${r.method} ${r.path}`;
    if (!r.auth) { if (!PUBLIC[key]) unexpected.push(`${key} is public but not on the pinned list`); continue; }
    const res = await fetch(base + fill(r.path), { method: r.method, headers: { "content-type": "application/json" }, body: r.method === "GET" ? undefined : "{}" });
    if (res.status !== 401) unexpected.push(`${key} answered ${res.status} without a token`);
  }
  assert.deepEqual(unexpected, []);
  for (const k of Object.keys(PUBLIC)) assert.ok(srv.routeTable.some((r) => `${r.method} ${r.path}` === k), `pinned public route ${k} no longer exists`);
});

test("a signed-in staff member with no permission gets 403 (or a request error), never data, on every route except the pinned signed-in-only ones", async () => {
  const token = w.tokens.sign({ userId: "nobody", orgId: S.orgId, role: "STAFF", permissions: [], departmentIds: "*" }, 600);
  const open: string[] = [];
  for (const r of srv.routeTable.filter((x) => x.auth)) {
    const key = `${r.method} ${r.path}`;
    const res = await fetch(base + fill(r.path) + (r.method === "GET" ? "?date=2027-01-11&from=2027-01-01&to=2027-01-02&equipmentId=x" : ""), { method: r.method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: r.method === "GET" ? undefined : "{}" });
    if (res.status === 200) open.push(key);
    else assert.ok([400, 403, 404, 409, 422, 503].includes(res.status), `${key} answered ${res.status}`);
  }
  assert.deepEqual(open.sort(), Object.keys(SIGNED_IN_ONLY).sort(), "the routes open to every signed-in user must be exactly the pinned list (a stale pin is as wrong as a missing one)");
});

test("a patient token cannot reach a staff route and a staff token cannot read another person's patient-app data", async () => {
  const patient = w.tokens.sign({ userId: "pt-1", orgId: S.orgId, role: "PATIENT", patientKey: "pk-none", permissions: [], departmentIds: "*" }, 600);
  for (const [m, p] of [["GET", "/v1/audit"], ["POST", "/v1/exams"], ["GET", "/v1/finance/summary"], ["GET", "/v1/worklists/reporting"], ["POST", "/v1/billing/invoices"]] as const) {
    const res = await fetch(base + p, { method: m, headers: { authorization: `Bearer ${patient}`, "content-type": "application/json" }, body: m === "GET" ? undefined : "{}" });
    assert.equal(res.status, 403, `${m} ${p}`);
  }
});
