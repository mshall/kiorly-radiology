import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const apiHttp = join(here, "../../api/src/http.ts");

describe("V4-P0-BRAND connect route aliases (radiology)", () => {
  it("dual-mounts hash UI aliases /kiorly-connect and /kiorex-connect onto Integrations", () => {
    const ux = readFileSync(join(here, "ux.js"), "utf8");
    assert.match(ux, /CONNECT_HASH/);
    assert.match(ux, /"#kiorly-connect"/);
    assert.match(ux, /"#kiorex-connect"/);
    assert.match(ux, /integrations/);
  });
  it("UI prefers /v1/kiorly-connect while API keeps dual /v1/kiorly-connect and legacy /v1/kiorex-connect", () => {
    const connect = readFileSync(join(here, "connect-ui.js"), "utf8");
    assert.match(connect, /"\/v1\/kiorly-connect"/);
    assert.doesNotMatch(connect, /\/v1\/kiorex-connect/);
    const http = readFileSync(apiHttp, "utf8");
    assert.match(http, /"\/v1\/kiorly-connect"/);
    assert.match(http, /"\/v1\/kiorex-connect"/);
  });
});
