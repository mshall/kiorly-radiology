// E50 Observability (shared engine @kiorly/engines requestStats): GET /v1/ops/slo (platform operations only), probes excluded, gauges on /metrics.
import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createWorld, who } from "./helpers.ts";
import { buildServer } from "../src/http.ts";
import { requestStats } from "@kiorly/engines";

test("GET /v1/ops/slo: platform operations only, counts real user traffic, ignores probes; /metrics carries the burn-rate gauges", async () => {
  const w = await createWorld(); const stats = new requestStats.ApiStats(); const srv = buildServer(w.app, w.tokens, { stats, metricsToken: "m" });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r)); const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const get = (path: string, who?: any) => fetch(base + path, { headers: who ? { authorization: `Bearer ${w.tokens.sign(who, 600)}` } : { authorization: "Bearer m" } });
  try {
    for (let i = 0; i < 3; i++) await fetch(base + "/healthz");
    assert.equal((await get("/metrics")).status, 200);
    const platform = who.kiorly("any");
    assert.equal((await get("/v1/ops/slo", who.admin("o1"))).status, 403, "a tenant admin does not see figures that cover every tenant");
    const noToken = await fetch(base + "/v1/ops/slo"); assert.equal(noToken.status, 401);
    const first = (await (await get("/v1/ops/slo", platform)).json()) as any;
    assert.equal(first.samples.h1, 2, "only the two rejected user calls counted (403 and 401, both good): the probes and the metrics scrape did not"); assert.match(first.scope, /this process/);
    for (let i = 0; i < 5; i++) await get("/v1/me", who.admin("o1"));
    const after = (await (await get("/v1/ops/slo", platform)).json()) as any; assert.ok(after.samples.h1 >= 6); assert.equal(after.alert.severity, "NONE"); assert.ok(after.latency.requests >= 6);
    for (let i = 0; i < 400; i++) stats.record("GET", "/v1/x", 500, 10);
    const burning = (await (await get("/v1/ops/slo", platform)).json()) as any; assert.equal(burning.alert.severity, "PAGE");
    const metrics = await (await get("/metrics")).text(); assert.match(metrics, /rm_slo_burn_rate\{slo="api-availability",window="h1"\} \d/);
  } finally { await new Promise((r) => srv.close(r)); await w.close(); }
});
