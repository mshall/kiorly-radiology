/**
 * DS-2 SP-6 stage 1 (Radiology): circuit breaker for the non-essential marketplace call (Kiorly Connect intake).
 * Pure, offline (injected fetch, injected clock). Covers: open after 3 consecutive failures, fail fast without the network, half-open single
 * probe after the 5-minute cooldown, close on success, re-open on a failed probe, timeout and 5xx count as failures but still reach the caller,
 * 4xx is a success, and the kiorly-connect wiring answers PROVIDER_ERROR honestly while the circuit is open.
 */
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { DomainError } from "@kiorly/radiology-domain";
import { breakerCooldownMs, breakerFetch, breakerThreshold, marketplaceCircuitStats, MarketplaceCircuitOpenError, resetMarketplaceCircuitsForTests } from "../src/marketplace-breaker.ts";
import { postConnectIntake } from "../src/kiorly-connect.ts";

const THRESHOLD = 3;
const FIVE_MIN = 5 * 60 * 1000;
const INTAKE = "http://market.test/api/v1/partners/v1/connection-requests";

beforeEach(() => {
  resetMarketplaceCircuitsForTests();
  delete process.env.KIORLY_MARKETPLACE_BREAKER_THRESHOLD;
  delete process.env.KIORLY_MARKETPLACE_BREAKER_COOLDOWN_MS;
});

test("defaults: 3 consecutive failures, 5-minute probe cooldown; env overrides them", () => {
  assert.equal(breakerThreshold(), THRESHOLD);
  assert.equal(breakerCooldownMs(), FIVE_MIN);
  process.env.KIORLY_MARKETPLACE_BREAKER_THRESHOLD = "4";
  process.env.KIORLY_MARKETPLACE_BREAKER_COOLDOWN_MS = "1000";
  assert.equal(breakerThreshold(), 4);
  assert.equal(breakerCooldownMs(), 1000);
});

test("opens after 3 failures, fails fast without calling the network, lets one probe through after the cooldown and closes on success", async () => {
  let t = 1_000_000;
  let calls = 0;
  const fail = (async () => { calls++; throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch;
  for (let i = 0; i < THRESHOLD; i++) await assert.rejects(breakerFetch("CONNECT_INTAKE", "http://m.test/x", {}, { fetchImpl: fail, now: () => t }), /ECONNREFUSED/);
  let st = marketplaceCircuitStats().CONNECT_INTAKE!;
  assert.equal(st.open, true);
  assert.equal(st.failures, 3);
  assert.equal(st.timesOpened, 1);

  await assert.rejects(breakerFetch("CONNECT_INTAKE", "http://m.test/x", {}, { fetchImpl: fail, now: () => t }), MarketplaceCircuitOpenError);
  assert.equal(calls, 3, "an open circuit does not touch the network");
  assert.equal(marketplaceCircuitStats().CONNECT_INTAKE!.shortCircuited, 1);

  t += FIVE_MIN - 1;
  await assert.rejects(breakerFetch("CONNECT_INTAKE", "http://m.test/x", {}, { fetchImpl: fail, now: () => t }), MarketplaceCircuitOpenError);
  assert.equal(calls, 3, "still open just before the probe window");
  t += 1;
  const ok = (async () => { calls++; return new Response("{}", { status: 200 }); }) as unknown as typeof fetch;
  const res = await breakerFetch("CONNECT_INTAKE", "http://m.test/x", {}, { fetchImpl: ok, now: () => t });
  assert.equal(res.status, 200);
  assert.equal(calls, 4, "the half-open probe reached the network");
  st = marketplaceCircuitStats().CONNECT_INTAKE!;
  assert.equal(st.open, false);
  assert.equal(st.failures, 0);
  assert.equal(st.probing, false);
  assert.equal(st.timesOpened, 1);
  assert.equal(st.shortCircuited, 2);
  assert.equal((await breakerFetch("CONNECT_INTAKE", "http://m.test/x", {}, { fetchImpl: ok, now: () => t })).status, 200, "closed again: calls pass through");
});

test("half-open: exactly one probe at a time; a failed probe (5xx) re-opens the circuit and the 5xx still reaches the caller", async () => {
  let t = 2_000_000;
  const down = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
  for (let i = 0; i < THRESHOLD; i++) assert.equal((await breakerFetch("CONNECT_INTAKE", "http://m.test/x", {}, { fetchImpl: down, now: () => t })).status, 503, "a 5xx counts as a failure but still reaches the caller");
  assert.equal(marketplaceCircuitStats().CONNECT_INTAKE!.open, true);
  t += FIVE_MIN;

  let release!: (r: Response) => void;
  const pending = new Promise<Response>((r) => { release = r; });
  let probes = 0;
  const slow = (async () => { probes++; return pending; }) as unknown as typeof fetch;
  const probe = breakerFetch("CONNECT_INTAKE", "http://m.test/x", {}, { fetchImpl: slow, now: () => t });
  assert.equal((await breakerFetch("CONNECT_INTAKE", "http://m.test/x", {}, { fetchImpl: slow, now: () => t }).catch((e: unknown) => e)) instanceof MarketplaceCircuitOpenError, true, "a second call while the probe is in flight fails fast");
  assert.equal(probes, 1, "only one half-open probe is let through");
  assert.equal(marketplaceCircuitStats().CONNECT_INTAKE!.probing, true);
  release(new Response("", { status: 500 }));
  assert.equal((await probe).status, 500, "the failed probe's 5xx reaches the caller");
  assert.equal(marketplaceCircuitStats().CONNECT_INTAKE!.open, true, "a failed probe re-opens the circuit");
  assert.equal(marketplaceCircuitStats().CONNECT_INTAKE!.probing, false);
  await assert.rejects(breakerFetch("CONNECT_INTAKE", "http://m.test/x", {}, { fetchImpl: slow, now: () => t }), MarketplaceCircuitOpenError, "re-opened for another full cooldown");
  assert.equal(probes, 1);
});

test("a timeout (aborted fetch) counts as a failure and opens the circuit; a 4xx counts as success; a 5xx counts as failure", async () => {
  let t = 4_000_000;
  let calls = 0;
  // what AbortSignal.timeout produces in Node: a DOMException named TimeoutError
  const timeout = (async () => { calls++; throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }); }) as unknown as typeof fetch;
  for (let i = 0; i < THRESHOLD; i++) await assert.rejects(breakerFetch("CONNECT_INTAKE", "http://m.test/x", { timeoutMs: 5 }, { fetchImpl: timeout, now: () => t }), /timeout/);
  assert.equal(marketplaceCircuitStats().CONNECT_INTAKE!.open, true, "timeouts open the circuit after the threshold");
  await assert.rejects(breakerFetch("CONNECT_INTAKE", "http://m.test/x", {}, { fetchImpl: timeout, now: () => t }), MarketplaceCircuitOpenError);
  assert.equal(calls, 3, "while open no network call is made");
  resetMarketplaceCircuitsForTests();

  // the breaker applies its timeout signal when the caller passes none
  let seenSignal: AbortSignal | undefined;
  const ok = (async (_input: string | URL | Request, init?: RequestInit) => { seenSignal = init?.signal ?? undefined; return new Response("{}", { status: 200 }); }) as unknown as typeof fetch;
  await breakerFetch("CONNECT_INTAKE", "http://m.test/x", { timeoutMs: 50 }, { fetchImpl: ok, now: () => t });
  assert.ok(seenSignal instanceof AbortSignal, "the default timeout signal reaches fetch");

  const s404 = (async () => new Response("", { status: 404 })) as unknown as typeof fetch;
  for (let i = 0; i < 5; i++) assert.equal((await breakerFetch("CONNECT_INTAKE", "http://m.test/x", {}, { fetchImpl: s404, now: () => t })).status, 404);
  assert.equal(marketplaceCircuitStats().CONNECT_INTAKE?.open ?? false, false, "4xx answers never open the circuit");

  resetMarketplaceCircuitsForTests();
  const s500 = (async () => new Response("", { status: 500 })) as unknown as typeof fetch;
  for (let i = 0; i < THRESHOLD; i++) await breakerFetch("CONNECT_INTAKE", "http://m.test/x", {}, { fetchImpl: s500, now: () => t });
  assert.equal(marketplaceCircuitStats().CONNECT_INTAKE!.open, true);
});

test("kiorly-connect wiring: repeated intake failures open the circuit; while open the request answers PROVIDER_ERROR honestly and makes no network call; recovery sends again", async () => {
  let t = 3_000_000;
  let calls = 0;
  const fail = (async () => { calls++; throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch;
  const deps = { fetchImpl: fail, now: () => t };
  const isProviderError = (re: RegExp) => (e: unknown) => e instanceof DomainError && (e as DomainError).code === "PROVIDER_ERROR" && re.test((e as Error).message);
  for (let i = 0; i < THRESHOLD; i++) {
    await assert.rejects(postConnectIntake(INTAKE, { headers: { "content-type": "application/json" }, body: "{}" }, deps), isProviderError(/could not be reached/));
  }
  assert.equal(calls, 3);
  assert.equal(marketplaceCircuitStats().CONNECT_INTAKE!.open, true);
  await assert.rejects(postConnectIntake(INTAKE, { headers: { "content-type": "application/json" }, body: "{}" }, deps), isProviderError(/temporarily unavailable/), "the open circuit answers honestly that the marketplace is temporarily unavailable");
  assert.equal(calls, 3, "the open circuit fails fast without touching the network");

  t += FIVE_MIN - 1;
  await assert.rejects(postConnectIntake(INTAKE, { headers: { "content-type": "application/json" }, body: "{}" }, deps), isProviderError(/temporarily unavailable/));
  assert.equal(calls, 3);
  t += 1;
  let okCalls = 0;
  const ok = (async () => { okCalls++; return new Response(JSON.stringify({ id: "request-1" }), { status: 200 }); }) as unknown as typeof fetch;
  const res = await postConnectIntake(INTAKE, { headers: { "content-type": "application/json" }, body: "{}" }, { fetchImpl: ok, now: () => t });
  assert.equal(res.status, 200);
  assert.equal(okCalls, 1, "after the cooldown the probe reaches the marketplace again");
  assert.equal(marketplaceCircuitStats().CONNECT_INTAKE!.open, false, "success closes the circuit");
});
