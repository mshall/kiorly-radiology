import test from "node:test";
import assert from "node:assert/strict";
import { withKiorlyEnv } from "../src/env-alias.ts";
import { feedConn } from "../src/reference-sync.ts";
import { passportMode } from "../src/kiorly-passport.client.ts";

test("KIORLY_* wins; the legacy KIOREX_* key is the fallback (dual read, 12 Dec 2026)", () => {
  assert.equal(withKiorlyEnv<Record<string, string | undefined>>({ KIOREX_PAY_URL: "https://old" }).KIORLY_PAY_URL, "https://old");
  assert.equal(withKiorlyEnv<Record<string, string | undefined>>({ KIOREX_PAY_URL: "https://old", KIORLY_PAY_URL: "https://new" }).KIORLY_PAY_URL, "https://new");
  assert.equal(withKiorlyEnv<Record<string, string | undefined>>({ RM_KIOREX_CLIENT_KEY: "k" }).RM_KIORLY_CLIENT_KEY, "k");
  assert.equal(withKiorlyEnv<Record<string, string | undefined>>({ OTHER: "x" }).OTHER, "x");
});
test("consumers accept either spelling", () => {
  assert.equal(passportMode({ KIOREX_PASSPORT_MODE: "real" }), "real");
  assert.equal(passportMode({ KIORLY_PASSPORT_MODE: "real" }), "real");
  assert.equal(feedConn({ KIOREX_PRODUCT_KEY: "kp", KIOREX_PRODUCT_SECRET: "s", KIOREX_FLAGS_URL: "https://x.example/f" })?.key, "kp");
});
