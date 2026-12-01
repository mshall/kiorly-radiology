// E50 Observability: burn-rate maths, the retained-hour windows, GET /v1/ops/slo (platform operations only), probes excluded, gauges on /metrics.
import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createWorld, who } from "./helpers.ts";
import { buildServer } from "../src/http.ts";
import { RollingStats, SLOS, burnRate, evaluateRetained, sli } from "../src/slo.ts";

test("burn rate: 1 = exactly on budget; a total outage on a 99.9% SLO burns 1000x; no traffic is not an outage", () => {
  const slo = SLOS[0]!;
  assert.ok(Math.abs(burnRate(slo, { good: 999, total: 1000 }) - 1) < 1e-9);
  assert.ok(Math.abs(burnRate(slo, { good: 0, total: 100 }) - 1000) < 1e-6);
  assert.equal(sli({ good: 0, total: 0 }), 1); assert.equal(burnRate(slo, { good: 0, total: 0 }), 0);
});

test("evaluation: fast burn pages only when the long and the short window agree; slow burn tickets; a recovered blip does not page", () => {
  const slo = SLOS[0]!; const bad = { good: 80, total: 100 }, fine = { good: 100, total: 100 };
  assert.equal(evaluateRetained(slo, { m5: bad, m30: bad, h1: bad }).severity, "PAGE");
  assert.equal(evaluateRetained(slo, { m5: fine, m30: bad, h1: bad }).severity, "TICKET", "the short window has recovered: no page, a ticket remains");
  assert.equal(evaluateRetained(slo, { m5: bad, m30: fine, h1: fine }).severity, "NONE", "a 5-minute blip alone is within budget");
});

test("rolling stats: buckets age out after an hour, windows are 5, 30 and 60 minutes, 4xx counts as good, 5xx and slow requests count as bad", () => {
  const s = new RollingStats(); const t = Date.parse("2027-01-10T08:00:30Z");
  s.record(200, 20, t - 50 * 60_000); s.record(500, 20, t - 20 * 60_000); s.record(404, 20, t - 2 * 60_000); s.record(200, 900, t - 60_000);
  const r = s.report(t); const a = r.slos[0]!, l = r.slos[1]!;
  assert.deepEqual([a.requests], [4]); assert.ok(a.sli < 1 && a.burn.h1 > 0 && a.burn.m30 > 0);
  assert.equal(l.sli, 0.75, "one of four requests was slower than 500 ms");
  assert.equal(new RollingStats().report(t).slos[0]!.severity, "NONE");
  s.record(200, 1, t + 2 * 3_600_000); assert.equal(s.report(t + 2 * 3_600_000).slos[0]!.requests, 1, "everything older than the retained hour is gone");
});

test("GET /v1/ops/slo: platform operations only, counts real user traffic, ignores probes; /metrics carries the burn-rate gauges", async () => {
  const w = await createWorld(); const stats = new RollingStats(); const srv = buildServer(w.app, w.tokens, { stats, metricsToken: "m" });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r)); const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const get = (path: string, who?: any) => fetch(base + path, { headers: who ? { authorization: `Bearer ${w.tokens.sign(who, 600)}` } : { authorization: "Bearer m" } });
  try {
    for (let i = 0; i < 3; i++) await fetch(base + "/healthz");
    assert.equal((await get("/metrics")).status, 200);
    const platform = who.kiorly("any");
    assert.equal((await get("/v1/ops/slo", who.admin("o1"))).status, 403, "a tenant admin does not see figures that cover every tenant");
    const noToken = await fetch(base + "/v1/ops/slo"); assert.equal(noToken.status, 401);
    const first = (await (await get("/v1/ops/slo", platform)).json()) as any;
    assert.equal(first.slos[0].requests, 2, "only the two rejected user calls counted (403 and 401, both good): the probes and the metrics scrape did not"); assert.match(first.scope, /this process/);
    for (let i = 0; i < 5; i++) await get("/v1/me", who.admin("o1"));
    const after = (await (await get("/v1/ops/slo", platform)).json()) as any; assert.ok(after.slos[0].requests >= 6); assert.equal(after.slos[0].severity, "NONE");
    for (let i = 0; i < 400; i++) stats.record(500, 10);
    const burning = (await (await get("/v1/ops/slo", platform)).json()) as any; assert.equal(burning.slos[0].severity, "PAGE");
    const metrics = await (await get("/metrics")).text(); assert.match(metrics, /rm_slo_burn_rate\{slo="api-availability",window="h1"\} \d/);
  } finally { await new Promise((r) => srv.close(r)); await w.close(); }
});
