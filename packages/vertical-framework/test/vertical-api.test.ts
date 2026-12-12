// KVF 1.5 /vertical/v1: one router for every vertical (contracts 1.57.0 kiorly-verticals fragment 0.2.0). Signature (here the real marketplace HMAC from
// @kiorly/contracts), organisation reach, flag per route family with the contract's FEATURE_DISABLED {key, scope}, input checks, declared fields only,
// routes a product does not serve answer ROUTE_NOT_SERVED.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { handleVerticalRequest } from "../src/index.ts";
import type { VerticalPorts, VerticalRequest } from "../src/index.ts";

const contracts = createRequire(import.meta.url)("@kiorly/contracts") as { signKiorlyRequest(i: Record<string, unknown>): { headers: Record<string, string> }; verifyKiorlyRequest(i: Record<string, unknown>): { ok: boolean } };
const SECRET = "vertical-test-secret-0123456789";
const off = new Set<string>(); const holds: string[] = []; const answered = new Map<string, string>(); const ratings = new Set<string>();
const ports: VerticalPorts = {
  product: "RADIOLOGY",
  async authenticate(r) { if (!contracts.verifyKiorlyRequest({ headers: r.headers, method: r.method, path: `/vertical/v1${r.path}`, body: r.rawBody || undefined, secret: SECRET }).ok) throw new Error("bad"); return { clientKey: "kx_radiology" }; },
  async reach(_c, o) { return o === "org_a" || o === "org_b"; },
  async featureOn(o, k) { return !off.has(`${o}:${k}`); },
  async providers() { return [{ orgRef: "org_a", name: "Alpha Imaging", timezone: "Africa/Cairo", homeVisits: false, internal: "never" } as never, { orgRef: "org_b", name: "Beta", timezone: "Africa/Cairo", homeVisits: false }]; },
  async services() { return [{ serviceRef: "ct", name: "CT head", durationMinutes: 30, atHome: false, priceMinor: null, currency: "EGP", depositMinor: null, selfBookable: false, costPrice: 1 } as never]; },
  async slots(_o, q) { return [{ startsAt: q.from, endsAt: new Date(Date.parse(q.from) + 1800_000).toISOString() }]; },
  async formsDue() { return [{ templateRef: "mri-safety", version: 2, kind: "QUESTIONNAIRE", title: "MRI safety", reason: "BEFORE_VISIT" }]; },
  async createHold(_o, h) { holds.push(h.holdRef); return { holdId: "hold_1", status: "HELD", expiresAt: "2027-01-10T08:10:00.000Z" }; },
  async confirmHold() { const e = new Error("the hold ran out") as Error & { code: string }; e.code = "HOLD_EXPIRED"; throw e; },
  async recordProviderRating(_o, r) { if (ratings.has(r.eventId)) return { recorded: false, ignored: "DUPLICATE" as const }; ratings.add(r.eventId); return { recorded: true }; },
  async recordSurveyResponse(_o, ref, r) { if (answered.has(ref)) { if (answered.get(ref) === r.responseId) return { recorded: true, replayed: true }; const e = new Error("answered") as Error & { code: string }; e.code = "ALREADY_ANSWERED"; throw e; } answered.set(ref, r.responseId); return { recorded: true, replayed: false }; },
};
function req(method: string, path: string, o: { body?: unknown; org?: string; query?: string; sign?: boolean } = {}): VerticalRequest {
  const rawBody = o.body === undefined ? "" : JSON.stringify(o.body);
  const signed = contracts.signKiorlyRequest({ clientKey: "kx_radiology", clientSecret: SECRET, method, path: `/vertical/v1${path}`, ...(rawBody ? { body: rawBody } : {}) });
  return { method, path, query: new URLSearchParams(o.query ?? ""), rawBody, headers: { ...(o.sign === false ? {} : signed.headers), ...(o.org ? { "X-Kiorly-Org-Ref": o.org } : {}) } };
}

test("signature: unsigned or tampered requests are 401; signed requests pass", async () => {
  assert.equal((await handleVerticalRequest(req("GET", "/providers", { sign: false }), ports)).status, 401);
  const r = req("POST", "/holds", { body: { holdRef: "h1" }, org: "org_a" }); r.rawBody = JSON.stringify({ holdRef: "tampered" });
  assert.equal((await handleVerticalRequest(r, ports)).status, 401);
  assert.equal((await handleVerticalRequest(req("GET", "/providers"), ports)).status, 200);
});
test("providers list only declared fields and only organisations with online booking on; services and slots need the organisation header", async () => {
  off.add("org_b:radiology.online_booking");
  const p = await handleVerticalRequest(req("GET", "/providers", { query: "product=RADIOLOGY" }), ports) as { body: { items: Record<string, unknown>[] } };
  assert.deepEqual(p.body.items, [{ orgRef: "org_a", name: "Alpha Imaging", timezone: "Africa/Cairo", homeVisits: false }], "no internal field, no switched-off organisation");
  assert.deepEqual((await handleVerticalRequest(req("GET", "/providers", { query: "product=DENTAL" }), ports)).body, { items: [] });
  assert.equal((await handleVerticalRequest(req("GET", "/services"), ports)).status, 400);
  assert.equal((await handleVerticalRequest(req("GET", "/services", { org: "org_z" }), ports)).status, 403);
  const off2 = await handleVerticalRequest(req("GET", "/services", { org: "org_b" }), ports); assert.equal(off2.status, 403); assert.deepEqual(off2.body, { code: "FEATURE_DISABLED", message: "radiology.online_booking is off for this organisation", key: "radiology.online_booking", scope: "org" });
  const s = await handleVerticalRequest(req("GET", "/services", { org: "org_a" }), ports) as { body: { items: Record<string, unknown>[] } };
  assert.deepEqual(s.body.items[0], { serviceRef: "ct", name: "CT head", durationMinutes: 30, atHome: false, priceMinor: null, currency: "EGP", depositMinor: null, selfBookable: false }, "null price kept (never invented), cost never sent");
  assert.equal((await handleVerticalRequest(req("GET", "/slots", { org: "org_a", query: "serviceRef=ct&from=2027-01-10T08:00:00Z&to=2027-03-10T08:00:00Z" }), ports)).status, 400, "window over 31 days");
  assert.equal(((await handleVerticalRequest(req("GET", "/slots", { org: "org_a", query: "serviceRef=ct&from=2027-01-10T08:00:00Z&to=2027-01-11T08:00:00Z" }), ports)).body as { items: unknown[] }).items.length, 1);
});
test("forms due, holds (1.56.0 routes may name the organisation in the body), domain errors keep their codes, unserved routes say so", async () => {
  assert.equal(((await handleVerticalRequest(req("GET", "/patients/pk_1/forms-due", { org: "org_a" }), ports)).body as { items: unknown[] }).items.length, 1);
  assert.equal((await handleVerticalRequest(req("POST", "/holds", { body: { holdRef: "h2", product: "DENTAL", orgRef: "org_a", serviceRef: "ct", startsAt: "2027-01-10T08:00:00Z", endsAt: "2027-01-10T08:30:00Z", channel: "KIOREX_APP" } }), ports)).status, 400, "wrong product");
  const h = await handleVerticalRequest(req("POST", "/holds", { body: { holdRef: "h3", product: "RADIOLOGY", orgRef: "org_a", serviceRef: "ct", startsAt: "2027-01-10T08:00:00Z", endsAt: "2027-01-10T08:30:00Z", channel: "KIOREX_APP", patientRef: "pk_1" } }), ports);
  assert.equal(h.status, 201); assert.deepEqual(holds, ["h3"]);
  const c = await handleVerticalRequest(req("POST", "/holds/hold_1/confirm", { body: {}, org: "org_a" }), ports); assert.equal(c.status, 409); assert.equal((c.body as { code: string }).code, "HOLD_EXPIRED");
  const n = await handleVerticalRequest(req("GET", "/patients/pk_1/plans", { org: "org_a" }), ports); assert.equal(n.status, 404); assert.equal((n.body as { code: string }).code, "ROUTE_NOT_SERVED");
  assert.equal((await handleVerticalRequest(req("GET", "/nowhere"), ports)).status, 404);
  assert.equal((await handleVerticalRequest({ ...req("POST", "/holds", { org: "org_a" }), rawBody: "[1]" }, ports)).status, 401, "a body that was not signed never reaches the router");
});

test("1.63.0 survey answers: organisation header and feedback flag, strict body, one answer per survey (same responseId replays, another is 409)", async () => {
  const body = { responseId: "resp-0001", nps: 9, comment: "kind staff", answeredAt: "2027-01-12T10:00:00.000Z" };
  assert.equal((await handleVerticalRequest(req("POST", "/surveys/sv_1/responses", { body }), ports)).status, 400, "header required");
  off.add("org_a:radiology.feedback"); const o = await handleVerticalRequest(req("POST", "/surveys/sv_1/responses", { body, org: "org_a" }), ports); off.delete("org_a:radiology.feedback");
  assert.equal(o.status, 403); assert.equal((o.body as { key: string }).key, "radiology.feedback");
  for (const b of [{ ...body, nps: 11 }, { ...body, responseId: "short" }, { ...body, extra: 1 }, { ...body, answeredAt: "yesterday" }]) assert.equal((await handleVerticalRequest(req("POST", "/surveys/sv_1/responses", { body: b, org: "org_a" }), ports)).status, 400);
  const ok = await handleVerticalRequest(req("POST", "/surveys/sv_1/responses", { body, org: "org_a" }), ports); assert.equal(ok.status, 200); assert.deepEqual(ok.body, { recorded: true, replayed: false });
  assert.deepEqual((await handleVerticalRequest(req("POST", "/surveys/sv_1/responses", { body, org: "org_a" }), ports)).body, { recorded: true, replayed: true });
  const other = await handleVerticalRequest(req("POST", "/surveys/sv_1/responses", { body: { ...body, responseId: "resp-0002" }, org: "org_a" }), ports); assert.equal(other.status, 409); assert.equal((other.body as { code: string }).code, "ALREADY_ANSWERED");
});

test("1.67.0 provider rating: organisation header and feedback flag, strict body (ids and numbers only), idempotent on eventId", async () => {
  const body = { eventId: "evt-rating-1", ratingId: "RADIOLOGY:branch_a", providerType: "RADIOLOGY", providerRef: "branch_a", orgRef: "org_a", average: 4.25, count: 8, distribution: { 1: 0, 2: 1, 3: 0, 4: 3, 5: 4 }, dimensions: { waiting: 3.5, staff: 4.8 }, updatedAt: "2027-01-12T10:00:00.000Z" };
  assert.equal((await handleVerticalRequest(req("POST", "/ratings", { body }), ports)).status, 400, "header required");
  for (const b of [{ ...body, comment: "text never travels" }, { ...body, average: 6 }, { ...body, distribution: { 1: 0, 2: 1 } }, { ...body, dimensions: { Waiting: 3 } }, { ...body, providerType: "SPA" }]) assert.equal((await handleVerticalRequest(req("POST", "/ratings", { body: b, org: "org_a" }), ports)).status, 400);
  assert.deepEqual((await handleVerticalRequest(req("POST", "/ratings", { body, org: "org_a" }), ports)).body, { recorded: true });
  assert.deepEqual((await handleVerticalRequest(req("POST", "/ratings", { body, org: "org_a" }), ports)).body, { recorded: false, ignored: "DUPLICATE" });
});
