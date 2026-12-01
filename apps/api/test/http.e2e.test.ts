import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { buildSite, createWorld, fullFlow, who, slot, bytes, integrity, dicomLike } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { buildServer, RateLimiter } from "../src/http.ts";

let w: World; let srv: Server; let base: string; let S: Site;
before(async () => {
  w = await createWorld();
  srv = buildServer(w.app, w.tokens, { verifyLimiter: new RateLimiter(5, 60_000) });
  await new Promise<void>((r) => srv.listen(0, r)); base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  S = await buildSite(w, { structure: "INTEGRATED_DEPARTMENT", connected: true, label: "http" });
});
after(async () => { await new Promise((r) => srv.close(r)); await w.close(); });

const call = async (token: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(base + path, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
};
const tok = (p: ReturnType<typeof who.reception>) => w.tokens.sign(p, 600);

test("HTTP: authentication required, bad tokens refused, unknown routes 404, errors never leak internals", async () => {
  assert.equal((await call(null, "GET", "/v1/audit")).status, 401);
  assert.equal((await call("garbage.token", "GET", "/v1/audit")).status, 401);
  assert.equal((await call(tok(who.reception(S.orgId)), "GET", "/v1/audit")).status, 403);
  assert.equal((await call(tok(who.admin(S.orgId)), "GET", "/v1/audit")).status, 200);
  assert.equal((await call(null, "GET", "/nope")).status, 404);
  assert.equal((await call(null, "GET", "/healthz")).status, 200);
  const e = await call(tok(who.reception(S.orgId)), "POST", "/v1/bookings", { serviceId: "x" });
  assert.ok(e.status >= 400 && e.status < 500 || e.status === 500); assert.ok(!JSON.stringify(e.body).includes("node_modules")); assert.ok(!JSON.stringify(e.body).includes("    at "));
});

test("HTTP: referral to report over the wire, with Idempotency-Key and status codes", async () => {
  const clinic = `clinic_${S.orgId}`; await w.app.provisionOrganization(who.kiorly(clinic), { id: clinic, name: clinic, orgCode: "CLH", structure: "INDEPENDENT_ORGANIZATION", kiorex: "DISCONNECTED" });
  const dr = tok(who.doctor(clinic)), rc = tok(who.reception(S.orgId)), tc = tok(who.tech(S.orgId)), rd = tok(who.radiologist(S.orgId));
  const iss = await call(dr, "POST", "/v1/referrals", { referralId: "http-ref", patientKey: S.patientKey, source: "KIORLY_CLINIC", items: [{ itemId: "i1", modality: "CT", procedureCode: "CT-HEAD", bodyRegion: "HEAD" }], clinicalIndication: "synthetic", priority: "ROUTINE", expiresAt: "2027-03-01T00:00:00.000Z" });
  assert.equal(iss.status, 200); const ref = iss.body.secureReference as string;
  assert.deepEqual((await call(null, "POST", "/v1/public/verify", { reference: ref })).body, { valid: true });
  assert.deepEqual((await call(null, "POST", "/v1/public/verify", { reference: "wrong" })).body, { valid: false });
  const cl = await call(rc, "POST", "/v1/referrals/claim", { reference: ref, patientProof: `ok:${S.patientKey}` }); assert.equal(cl.status, 200);
  assert.ok(!JSON.stringify(cl.body).includes(S.patientKey), "disclosure carries no patient identifier");
  const t = slot("09");
  const b1 = await call(rc, "POST", "/v1/bookings", { serviceId: S.ctService, patientKey: S.patientKey, equipmentId: S.ct, ...t, referralId: "http-ref", referralItemId: "i1" }, { "idempotency-key": "bk-http-1" });
  const b2 = await call(rc, "POST", "/v1/bookings", { serviceId: S.ctService, patientKey: S.patientKey, equipmentId: S.ct, ...t, referralId: "http-ref", referralItemId: "i1" }, { "idempotency-key": "bk-http-1" });
  assert.equal(b1.status, 200); assert.equal(b2.body.replayed, true);
  const clash = await call(rc, "POST", "/v1/bookings", { serviceId: S.ctService, patientKey: S.patientKey, equipmentId: S.ct, ...t, referralId: "http-ref", referralItemId: "i1" }, { "idempotency-key": "bk-http-2" });
  assert.equal(clash.status, 409); assert.equal(clash.body.error, "SLOT_UNAVAILABLE");
  assert.equal((await call(rc, "POST", "/v1/bookings/bk-http-1/confirm")).status, 200);
  assert.equal((await call(rc, "POST", "/v1/bookings/bk-http-1/check-in")).body.state, "CHECKED_IN");
  const ex = await call(rc, "POST", "/v1/exams", { bookingId: "bk-http-1" }); assert.equal(ex.status, 200);
  const id = ex.body.examId as string;
  assert.equal((await call(rc, "POST", `/v1/exams/${id}/identity`, { proof: `ok:${S.patientKey}` })).body.confirmed, true);
  const early = await call(tc, "POST", `/v1/exams/${id}/start`); assert.equal(early.status, 422); assert.ok(early.body.blockers.includes("SCREENING_NOT_CLEARED_BY_CLINICIAN"));
  assert.equal((await call(rd, "POST", `/v1/exams/${id}/screen`, { answers: { pregnancy: "NO" }, decision: { decision: "CLEARED", reason: "reviewed" } })).status, 200);
  assert.equal((await call(tc, "POST", `/v1/exams/${id}/schedule`, { equipmentId: S.ct })).status, 200);
  assert.equal((await call(tc, "POST", `/v1/exams/${id}/start`)).body.state, "IN_PROGRESS");
  assert.equal((await call(tc, "POST", `/v1/exams/${id}/acquisition`, { outcome: "COMPLETE" })).body.state, "ACQUIRED");
  const pdf = bytes("%PDF-1.7 synthetic report attachment");
  const up = await call(tc, "POST", `/v1/exams/${id}/upload`, { base64: Buffer.from(pdf).toString("base64"), sha256: integrity(pdf) }); assert.equal(up.body.kind, "PDF");
  const bad = await call(tc, "POST", `/v1/exams/${id}/upload`, { base64: Buffer.from(bytes("MZ-exe")).toString("base64"), sha256: "x" }); assert.equal(bad.status, 415);
  const wl = await call(tc, "GET", "/v1/worklists/technician"); assert.equal(wl.status, 200); assert.ok(wl.body.some((x: any) => x.id === id));
});

test("HTTP: verify endpoint is rate limited and stays uniform", async () => {
  let limited = 0; for (let i = 0; i < 10; i++) { const r = await call(null, "POST", "/v1/public/verify", { reference: `guess-${i}` }); if (r.status === 429) limited++; else assert.deepEqual(r.body, { valid: false }); }
  assert.ok(limited >= 4);
});

test("performance (local, indicative only, not a capacity claim): 120 concurrent bookings on distinct slots", async () => {
  const s = await buildSite(w, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "perf" });
  await w.app.setConfig(who.kiorly(s.orgId), "walk_in_modalities", ["US"], "policy");
  const adm = who.admin(s.orgId);
  for (let i = 0; i < 6; i++) await w.app.addEquipment(adm, { id: `${s.orgId}_u${i}`, branchId: s.branchId, name: `US ${i}`, modalities: ["US"] });
  const r = who.reception(s.orgId); const t0 = performance.now(); const lat: number[] = [];
  const jobs = Array.from({ length: 120 }, (_, i) => { const m = Math.floor(i / 6) * 30; const hh = String(8 + Math.floor(m / 60)).padStart(2, "0"); const mm = String(m % 60).padStart(2, "0");
    return (async () => { const a = performance.now(); await w.app.createBooking(r, { bookingId: `pf${i}`, serviceId: s.usService, patientKey: s.patientKey, equipmentId: `${s.orgId}_u${i % 6}`, ...slot(hh, mm, 20) }); lat.push(performance.now() - a); })(); });
  const res = await Promise.allSettled(jobs); const total = performance.now() - t0;
  const failures = res.filter((x) => x.status === "rejected").map((x) => ((x as PromiseRejectedResult).reason as Error).message);
  assert.deepEqual(failures, []);
  lat.sort((a, b) => a - b);
  console.log(`# perf (local Postgres, pool=10, synthetic): 120 bookings in ${total.toFixed(0)} ms, p50 ${lat[60]!.toFixed(0)} ms, p95 ${lat[113]!.toFixed(0)} ms`);
});

test("web UI: served with strict CSP, traversal and unknown types refused", async () => {
  const w = await createWorld();
  const server = buildServer(w.app, w.tokens); await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    const ok = await fetch(`${base}/app/`); const html = await ok.text();
    assert.equal(ok.status, 200); assert.match(html, /Kiorly Radiology/); assert.match(ok.headers.get("content-security-policy")!, /script-src 'self'/);
    assert.match(html, /not for diagnostic use/);
    assert.equal((await fetch(`${base}/app/app.js`)).status, 200);
    assert.equal((await fetch(`${base}/app/..%2f..%2fapi%2fpackage.json`)).status, 404);
    assert.equal((await fetch(`${base}/app/package.json`)).status, 404);
    assert.ok(!/innerHTML/.test(await (await fetch(`${base}/app/app.js`)).text()), "UI must never write server text via innerHTML");
  } finally { server.close(); await w.close(); }
});

test("RIS HTTP surface: documents, public verification, shares, billing export, probes and metrics", async () => {
  const { createWorld, buildSite, who, fullFlow } = await import("./helpers.ts");
  const { buildServer } = await import("../src/http.ts");
  const w2 = await createWorld(); const srv = buildServer(w2.app, w2.tokens, { metricsToken: "m-token" });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r)); const port = (srv.address() as any).port; const u = (p: string) => `http://127.0.0.1:${port}${p}`;
  try {
    const s = await buildSite(w2, { structure: "INDEPENDENT_ORGANIZATION", connected: false, label: "httpris" }); const f = await fullFlow(w2, s, { hh: "09" }); await w2.app.releaseReport(f.rad, f.reportId);
    const H = (p: any) => ({ authorization: `Bearer ${w2.tokens.sign(p, 600)}`, "content-type": "application/json" });
    const docJ = await (await fetch(u(`/v1/reports/${f.reportId}/document`), { headers: H(f.rad) })).json() as any; assert.ok(docJ.document.verificationCode);
    const html = await fetch(u(`/v1/reports/${f.reportId}/document?format=html`), { headers: H(f.rad) }); assert.match(html.headers.get("content-security-policy")!, /default-src 'none'/); assert.match(await html.text(), /Radiology report/);
    const pdf = await fetch(u(`/v1/reports/${f.reportId}/document?format=pdf`), { headers: H(f.rad) }); assert.equal(pdf.headers.get("content-type"), "application/pdf");
    assert.equal((await fetch(u(`/v1/reports/${f.reportId}/document`))).status, 401);
    const v = await (await fetch(u("/v1/public/report-verify"), { method: "POST", body: JSON.stringify({ code: docJ.document.verificationCode }) })).json() as any; assert.equal(v.valid, true);
    const sh = await (await fetch(u(`/v1/reports/${f.reportId}/shares`), { method: "POST", headers: H(f.rad), body: JSON.stringify({ audience: "THIRD_PARTY", basis: "PATIENT_REQUEST", consentBy: "patient" }) })).json() as any;
    const open = await (await fetch(u("/v1/public/shares/open"), { method: "POST", body: JSON.stringify({ token: sh.token }) })).json() as any; assert.equal(open.document.accession, docJ.document.accession);
    assert.equal((await fetch(u("/v1/public/shares/open"), { method: "POST", body: JSON.stringify({ token: "nope" }) })).status, 404);
    const csv = await fetch(u("/v1/billing/export"), { headers: H(who.admin(s.orgId)) }); assert.match(csv.headers.get("content-type")!, /text\/csv/);
    assert.equal((await fetch(u("/healthz"))).status, 200); assert.equal((await fetch(u("/readyz"))).status, 200);
    assert.equal((await fetch(u("/metrics"))).status, 401);
    const m = await (await fetch(u("/metrics"), { headers: { authorization: "Bearer m-token" } })).text(); assert.match(m, /rm_up 1/); assert.match(m, /rm_critical_unacknowledged \d+/); assert.match(m, /rm_http_requests_total\{class="2xx"\}/); assert.ok(!/patient|accession/i.test(m));
    assert.equal((await fetch(u(`/v1/reports/${f.reportId}/document`), { headers: H(who.reception("other-org")) })).status, 404, "another tenant sees nothing");
  } finally { srv.close(); await w2.close(); }
});
