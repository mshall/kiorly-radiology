// E50 Observability: GET /v1/ops/slo (platform operations only), probes and unmatched paths excluded, burn-rate gauges on /metrics.
import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createWorld, who } from "./helpers.ts";
import { buildServer } from "../src/http.ts";
import { Metrics } from "../src/metrics.ts";

test("GET /v1/ops/slo: platform operations only, counts user traffic, ignores probes and unknown paths; /metrics carries the gauges", async () => {
  const w = await createWorld(); const metrics = new Metrics(); const srv = buildServer(w.app, w.tokens, { metrics, metricsToken: "m" });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r)); const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const get = (path: string, p?: any) => fetch(base + path, { headers: p ? { authorization: `Bearer ${w.tokens.sign(p, 600)}` } : { authorization: "Bearer m" } });
  try {
    for (let i = 0; i < 3; i++) { await fetch(base + "/healthz"); await fetch(base + "/readyz"); await fetch(base + "/nowhere"); }
    assert.equal((await get("/metrics")).status, 200);
    assert.equal((await get("/v1/ops/slo", who.admin("o1"))).status, 403); assert.equal((await fetch(base + "/v1/ops/slo")).status, 401);
    const first = (await (await get("/v1/ops/slo", who.kiorly("any"))).json()) as any;
    assert.equal(first.samples.h1, 2, "only the two rejected user calls counted"); assert.match(first.scope, /this process/);
    for (let i = 0; i < 400; i++) metrics.stats.record("GET", "/v1/x", 500, 10);
    assert.equal(((await (await get("/v1/ops/slo", who.kiorly("any"))).json()) as any).alert.severity, "PAGE");
    assert.match(await (await get("/metrics")).text(), /kd_slo_burn_rate\{slo="api-availability",window="h1"\} \d/);
  } finally { await new Promise<void>((r) => { srv.close(() => r()); srv.closeAllConnections(); }); await w.close(); }
});
