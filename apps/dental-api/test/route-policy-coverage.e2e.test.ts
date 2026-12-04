// E02 Authorization: no route is open by accident. Every route is called (a) without a token and (b) by a signed-in staff member who holds NO permission.
// Anything that still answers 200 must be on the pinned list below, with the reason; a new route that is open to every signed-in user fails this test until someone decides.
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { buildSite, createWorld } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";

let w: World; let S: Site;
before(async () => { w = await createWorld(); S = await buildSite(w, { label: "rpc" }); });
after(async () => { await w.close(); });
const routes = () => (w.server as unknown as { routeTable: { method: string; path: string; auth: boolean }[] }).routeTable;

/** Routes a signed-in user without any permission may call and get an answer for. */
const SIGNED_IN_ONLY: Record<string, string> = {};
/** Routes that are public by design. */
const PUBLIC: Record<string, string> = {
  "GET /healthz": "liveness", "GET /readyz": "readiness",
  "POST /v1/pay/callbacks": "WS5 Kiorly Pay product callback: signWebhook signature over the raw body (current or previous secret), each event applied once",
  "POST /api/v1/webhooks/kiorex/communications": "ADR-101 hub status callback: HMAC signature over the raw body (current or previous secret), de-duplicated on the event id",
  "GET /v1/auth/config": "what the sign-in page offers (Passport availability, test sign-in on or off); no personal data",
  "POST /v1/auth/passport": "the Passport code exchange (mounted only when Passport sign-in is wired): the ID token is verified server-side and only invited staff get a session",
  "GET /v1/auth/dev-orgs": "development and simulated mode only (devLogin option), not mounted in production", "POST /v1/auth/dev-login": "development and simulated mode only, not mounted in production",
};
const fill = (path: string) => path.replace(/:[a-zA-Z]+/g, "x");

test("every route that needs a signed-in user refuses a request without a token; the public ones are exactly the pinned list", async () => {
  const unexpected: string[] = [];
  for (const r of routes()) {
    const key = `${r.method} ${r.path}`;
    if (!r.auth) { if (!PUBLIC[key]) unexpected.push(`${key} is public but not on the pinned list`); continue; }
    const res = await fetch(w.base + fill(r.path), { method: r.method, headers: { "content-type": "application/json", "idempotency-key": "route-policy-key" }, body: r.method === "GET" ? undefined : "{}" });
    if (res.status !== 401) unexpected.push(`${key} answered ${res.status} without a token`);
  }
  assert.deepEqual(unexpected, []);
  for (const k of Object.keys(PUBLIC)) if (!/dev-|auth\/passport/.test(k)) assert.ok(routes().some((r) => `${r.method} ${r.path}` === k), `pinned public route ${k} no longer exists`);
});

test("a signed-in staff member with no permission gets 403 (or a request error), never data, on every route except the pinned signed-in-only ones", async () => {
  const token = w.tokens.sign({ userId: "nobody", orgId: S.orgId, role: "STAFF", permissions: [] }, 600);
  const open: string[] = [];
  for (const r of routes().filter((x) => x.auth)) {
    const key = `${r.method} ${r.path}`;
    const res = await fetch(w.base + fill(r.path) + (r.method === "GET" ? "?date=2027-02-11&from=2027-02-01&to=2027-03-01" : ""), { method: r.method, headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "idempotency-key": "route-policy-key" }, body: r.method === "GET" ? undefined : "{}" });
    if (res.status === 200) open.push(key); else assert.ok([400, 403, 404, 409, 422, 503].includes(res.status), `${key} answered ${res.status}`);
  }
  assert.deepEqual(open.sort(), Object.keys(SIGNED_IN_ONLY).sort(), "the routes open to every signed-in user must be exactly the pinned list");
});

test("the platform-admin plane refuses a clinic administrator, and the patient-app service plane refuses every staff role", async () => {
  const adm = { userId: "admin-1", orgId: S.orgId, role: "STAFF" as const, permissions: ["dental.view", "dental.admin"] };
  for (const [m, p] of [["POST", "/v1/admin/organizations"], ["PUT", "/v1/admin/organizations/x/flags"], ["PUT", "/v1/admin/organizations/x/entitlements"], ["GET", "/v1/admin/organizations"], ["POST", "/v1/admin/onboard"]] as const) {
    const res = await w.call(adm, m, p, m === "GET" ? undefined : {}); assert.equal(res.status, 403, `${m} ${p}`);
  }
  for (const [m, p] of [["POST", "/v1/service/link/redeem"], ["POST", "/v1/service/patient-home"], ["POST", "/v1/service/appointment-request"], ["POST", "/v1/service/pay/invoices"], ["POST", "/v1/service/pay/invoices/x/payments"], ["POST", "/v1/service/pay/payments"], ["POST", "/v1/service/pay/payments/x"], ["POST", "/v1/service/pay/refunds"]] /* link/revoke is deliberately also a front-desk action (patients may ask staff to unlink) */ as const) {
    assert.equal((await w.call(adm, m, p, {})).status, 403, `${m} ${p}`);
  }
});
