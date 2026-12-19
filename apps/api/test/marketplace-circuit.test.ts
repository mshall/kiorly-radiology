import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { guardedFetch, marketplaceCircuitStats, MarketplaceCircuitOpenError, resetMarketplaceCircuitsForTests } from "../src/marketplace-circuit.ts";

beforeEach(() => { resetMarketplaceCircuitsForTests(); process.env.KIORLY_MARKETPLACE_BREAKER_THRESHOLD = "3"; process.env.KIORLY_MARKETPLACE_BREAKER_COOLDOWN_MS = "1000"; });

test("opens after N failures, fails fast without touching the network, probes after the cooldown, closes on success", async () => {
  let t = 1_000_000; let calls = 0; let healthy = false;
  const f = guardedFetch("PARTNER_API", { now: () => t, log: () => {}, fetchImpl: (async () => { calls++; if (!healthy) throw new Error("ECONNREFUSED"); return new Response("{}"); }) as unknown as typeof fetch });
  for (let i = 0; i < 3; i++) await assert.rejects(f("http://m.test/x"), /ECONNREFUSED/);
  assert.equal(marketplaceCircuitStats().PARTNER_API!.open, true);
  await assert.rejects(f("http://m.test/x"), MarketplaceCircuitOpenError); assert.equal(calls, 3);
  t += 1500; healthy = true; assert.equal((await f("http://m.test/x")).status, 200); assert.equal(marketplaceCircuitStats().PARTNER_API!.open, false);
});

test("a 5xx counts as a failure but still reaches the caller; a 4xx does not", async () => {
  const s503 = guardedFetch("PARTNER_API", { log: () => {}, fetchImpl: (async () => new Response("", { status: 503 })) as unknown as typeof fetch });
  for (let i = 0; i < 3; i++) assert.equal((await s503("http://m.test/x")).status, 503);
  assert.equal(marketplaceCircuitStats().PARTNER_API!.open, true);
  resetMarketplaceCircuitsForTests();
  const s404 = guardedFetch("PARTNER_API", { log: () => {}, fetchImpl: (async () => new Response("", { status: 404 })) as unknown as typeof fetch });
  for (let i = 0; i < 6; i++) await s404("http://m.test/x");
  assert.equal(marketplaceCircuitStats().PARTNER_API!.open, false);
});
