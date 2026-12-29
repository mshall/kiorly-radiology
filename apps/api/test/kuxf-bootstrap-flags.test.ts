import test, { after, afterEach, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { signSnapshot } from "@kiorly/contracts";
import { rejectsCode, buildSite, createWorld, who } from "./helpers.ts";
import type { World, Site } from "./helpers.ts";
import { buildServer } from "../src/http.ts";
import { installFlagCache } from "../src/flag-snapshot-cache.ts";
import { createRadiologyFlagConsumer, flagCacheConfig } from "../src/radiology-flag-snapshot.factory.ts";

/**
 * W436 (follow-up of W404): the Radiology staff bootstrap `flags` map carries the KUXF kill switches the staff app reads (`kuxf.deep_links`, `kuxf.barcode`,
 * `kuxf.offline`; class Module, default ON, no lock, no gate). The app treats an absent key as ON and only an explicit false as OFF, and this map lists
 * only flags that are ON, so a switched-off key has to be written as false. Real Postgres, synthetic data.
 */
const KUXF = ["kuxf.deep_links", "kuxf.barcode", "kuxf.offline", "kuxf.wallet", "kuxf.nfc"] as const;
const SECRET = "test-flags-secret-0123456789";
let w: World; let srv: Server; let base = ""; let S: Site; let S2: Site; let dir = ""; const clock = 1_800_000_000_000;
before(async () => {
  w = await createWorld();
  srv = buildServer(w.app, w.tokens, { devLogin: true });
  await new Promise<void>((r) => srv.listen(0, r));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  S = await buildSite(w, { structure: "INTEGRATED_DEPARTMENT", connected: false, label: "kx1" });
  S2 = await buildSite(w, { structure: "INTEGRATED_DEPARTMENT", connected: false, label: "kx2" });
});
after(async () => { await new Promise((r) => srv.close(r)); await w.close(); });
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "rm-kuxf-")); installFlagCache(null); });
afterEach(() => { installFlagCache(null); rmSync(dir, { recursive: true, force: true }); });

const boot = async (site: Site) => {
  const res = await fetch(`${base}/v1/mobile/bootstrap`, { headers: { authorization: `Bearer ${w.tokens.sign(who.radiologist(site.orgId), 600)}` } });
  assert.equal(res.status, 200); return (await res.json()) as { flags: Record<string, boolean>; modules: unknown; entitlement: unknown; permissions: unknown; org: unknown };
};
const strip = (b: Record<string, unknown>) => { const { flags: _f, serverTime: _s, ...rest } = b; return rest; };
const kuxfOf = (f: Record<string, boolean>) => Object.fromEntries(KUXF.map((k) => [k, f[k]]));
const ALL_ON = { "kuxf.deep_links": true, "kuxf.barcode": true, "kuxf.offline": true, "kuxf.wallet": true, "kuxf.nfc": true };
const env = () => ({ KIORLY_CONTROL_PLANE_URL: "http://cp.test", KIORLY_FLAGS_PRODUCT_KEY: "ff_radiology_test", KIORLY_FLAGS_SECRET: SECRET, KIORLY_FLAGS_CACHE_PATH: join(dir, "cache.json") });
async function installSnapshot(flags: { key: string; off?: boolean }[]) {
  const body = { product: "kiorly-radiology", version: 1, generatedAt: "2026-12-19T10:00:00.000Z", flags: flags.map((f) => ({ key: f.key, class: "MODULE", scopes: ["GLOBAL", "MARKET", "ORG"], dependsOn: [], launchLocked: false, gateSatisfied: false, values: f.off ? { global: "OFF" } : {} })) };
  const fetchImpl = (async () => new Response(JSON.stringify({ ...body, signature: signSnapshot(SECRET, body) }), { status: 200 })) as unknown as typeof fetch;
  const c = createRadiologyFlagConsumer(flagCacheConfig(env(), "kiorly-radiology")!, env(), { now: () => clock, log: () => {}, fetch: fetchImpl });
  installFlagCache(c); assert.equal(await c.refresh(), true);
}

test("every kuxf key is present and true by default, the other flags keep their meaning, and nothing but the kill switches is added", async () => {
  await w.app.setConfig(who.kiorly(S.orgId), "flags", { enabled: [], gateEvidence: {} }, "kuxf test: no explicit flags");
  const b = await boot(S);
  assert.deepEqual(kuxfOf(b.flags), ALL_ON);
  assert.equal(b.flags["radiology.enabled"], true);
  assert.deepEqual(Object.keys(b.flags).filter((k) => k.startsWith("kuxf.")).sort(), [...KUXF].sort());
  assert.ok(Object.keys(b.flags).filter((k) => !k.startsWith("kuxf.")).every((k) => b.flags[k] === true), "non-kuxf flags are listed only when ON");
});

test("an organisation override of one key turns only that key false, only for that organisation; the other flags and modules are unchanged; restoring it brings true back", async () => {
  const before = await boot(S); const otherBefore = await boot(S2);
  await w.app.setConfig(who.admin(S.orgId), "flags", { enabled: [], disabled: ["kuxf.barcode"] }, "kuxf test: the centre switches barcode off");
  const off = await boot(S);
  assert.deepEqual(kuxfOf(off.flags), { ...ALL_ON, "kuxf.barcode": false });
  assert.deepEqual({ ...off.flags, "kuxf.barcode": true }, before.flags, "nothing else changed in the map");
  assert.deepEqual(strip(off), strip(before), "modules, entitlement and permissions unchanged");
  assert.deepEqual((await boot(S2)).flags, otherBefore.flags, "another organisation is unaffected");
  await w.app.setConfig(who.admin(S.orgId), "flags", { enabled: [], disabled: [] }, "kuxf test: restored");
  assert.deepEqual((await boot(S)).flags, before.flags);
});

test("the config validation accepts kuxf keys in disabled, never the master switch, and still refuses unknown keys", async () => {
  await w.app.setConfig(who.admin(S2.orgId), "flags", { enabled: [], disabled: [...KUXF] }, "kuxf test: all three off");
  assert.deepEqual(kuxfOf((await boot(S2)).flags), { "kuxf.deep_links": false, "kuxf.barcode": false, "kuxf.offline": false, "kuxf.wallet": false, "kuxf.nfc": false });
  await rejectsCode(w.app.setConfig(who.admin(S2.orgId), "flags", { enabled: [], disabled: ["radiology.enabled"] }, "no"), "INVALID_CONFIG");
  await rejectsCode(w.app.setConfig(who.admin(S2.orgId), "flags", { enabled: [], disabled: ["kuxf.unknown_key"] }, "no"), "INVALID_CONFIG");
  await w.app.setConfig(who.admin(S2.orgId), "flags", { enabled: [], disabled: [] }, "kuxf test: restored");
});

test("a global OFF in the control-plane snapshot turns each key false for every organisation, and only that key", async () => {
  const base0 = (await boot(S)).flags;
  for (const k of KUXF) {
    await installSnapshot(KUXF.map((key) => ({ key, off: key === k })));
    for (const site of [S, S2]) {
      const f = (await boot(site)).flags;
      assert.equal(f[k], false, `${k} off`);
      assert.deepEqual({ ...f, [k]: true }, base0, `${k}: nothing else changed`);
    }
    installFlagCache(null);
  }
  assert.deepEqual((await boot(S)).flags, base0, "cache removed: back to the default");
});

test("a snapshot that does not list the keys at all (control plane on an older catalogue) leaves them ON", async () => {
  await installSnapshot([{ key: "radiology.queue" }]);
  assert.deepEqual(kuxfOf((await boot(S)).flags), ALL_ON);
});

test("a switched-off key never changes the entitlement, the modules or the permissions", async () => {
  const before = await boot(S2);
  await w.app.setConfig(who.admin(S2.orgId), "flags", { enabled: [], disabled: [...KUXF] }, "kuxf test: all off");
  const off = await boot(S2);
  await w.app.setConfig(who.admin(S2.orgId), "flags", { enabled: [], disabled: [] }, "kuxf test: restored");
  assert.deepEqual(strip(off), strip(before));
});
