// D-AM (W351): the served design tokens are the pinned @kiorly/ui-components release, byte for byte; the pinned tarball is the one in vendor/.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { PINNED_TARBALL, packagedTokens } from "../scripts/sync-ui-tokens.ts";

const root = new URL("..", import.meta.url).pathname;

test("apps/web/public/kiorly-tokens.css equals the tokens of the pinned @kiorly/ui-components tarball", () => {
  assert.ok(readFileSync(`${root}apps/web/public/kiorly-tokens.css`).equals(packagedTokens()), "run: node scripts/sync-ui-tokens.ts");
});

test("exactly one ui-components tarball is vendored and it is the pinned one (release 0.10.0, sha256 from SHA256SUMS.txt)", () => {
  const tgz = readdirSync(`${root}vendor`).filter((f) => f.startsWith("kiorly-ui-components-"));
  assert.deepEqual(tgz, [PINNED_TARBALL.replace("vendor/", "")]);
  assert.equal(createHash("sha256").update(readFileSync(`${root}${PINNED_TARBALL}`)).digest("hex"), "1bbfc782b9f1a76e8e4b404a94a103cecce0c8869926e8399e32297fc5c43629");
});
