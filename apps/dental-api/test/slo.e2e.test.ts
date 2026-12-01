// E50 Observability: GET /v1/ops/slo (platform operations only), probes and unmatched paths excluded, burn-rate gauges on /metrics.
import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createWorld, who } from "./helpers.ts";
import { buildServer } from "../src/http.ts";
import { Metrics } from "../src/metrics.ts";
import { SLOS, RollingStats, burnRate, evaluateRetained } from "../src/slo.ts";

test("burn rate and evaluation match the platform contract (same maths as platform/engines/slo.ts)", () => {
  const slo = SLOS[0]!; assert.ok(Math.abs(burnRate(slo, { good: 999, total: 1000 }) - 1) < 1e-9); assert.ok(Math.abs(burnRate(slo, { good: 0, total: 10 }) - 1000) < 1e-6);
  const bad = { good: 80, total: 100 }, fine = { good: 100, total: 100 };
  assert.equal(evaluateRetained(slo, { m5: bad, m30: bad, h1: bad }).severity, "PAGE"); assert.equal(evaluateRetained(slo, { m5: fine, m30: bad, h1: bad }).severity, "TICKET"); assert.equal(evaluateRetained(slo, { m5: bad, m30: fine, h1: fine }).severity, "NONE");
  const s = new RollingStats(); const t = Date.parse("2027-02-10T08:00:30Z"); s.record(200, 10, t - 55 * 60_000); s.record(503, 10, t - 59_000); s.record(404, 800, t - 61_000);
  const r = s.report(t); assert.equal(r.slos[0]!.requests, 3); assert.ok(r.slos[0]!.sli < 1); assert.ok(Math.abs(r.slos[1]!.sli - 2 / 3) < 1e-9);
});

test("GET /v1/ops/slo: platform operations only, counts user traffic, ignores probes and unknown paths; /metrics carries the gauges", async () => {
  const w = await createWorld(); const metrics = new Metrics(); const srv = buildServer(w.app, w.tokens, { metrics, metricsToken: "m" });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r)); const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const get = (path: string, p?: any) => fetch(base + path, { headers: p ? { authorization: `Bearer ${w.tokens.sign(p, 600)}` } : { authorization: "Bearer m" } });
  try {
    for (let i = 0; i < 3; i++) { await fetch(base + "/healthz"); await fetch(base + "/readyz"); await fetch(base + "/nowhere"); }
    assert.equal((await get("/metrics")).status, 200);
    assert.equal((await get("/v1/ops/slo", who.admin("o1"))).status, 403); assert.equal((await fetch(base + "/v1/ops/slo")).status, 401);
    const first = (await (await get("/v1/ops/slo", who.kiorly("any"))).json()) as any;
    assert.equal(first.slos[0].requests, 2, "only the two rejected user calls counted"); assert.match(first.scope, /this process/);
    for (let i = 0; i < 400; i++) metrics.stats.record(500, 10);
    assert.equal(((await (await get("/v1/ops/slo", who.kiorly("any"))).json()) as any).slos[0].severity, "PAGE");
    assert.match(await (await get("/metrics")).text(), /kd_slo_burn_rate\{slo="api-availability",window="h1"\} \d/);
  } finally { await new Promise<void>((r) => { srv.close(() => r()); srv.closeAllConnections(); }); await w.close(); }
});
