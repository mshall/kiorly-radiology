import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const apiHttp = join(here, "../../api/src/http.ts");

describe("connect routes (radiology)", () => {
  it("the hash UI route /kiorly-connect opens Integrations", () => {
    const ux = readFileSync(join(here, "ux.js"), "utf8");
    assert.match(ux, /CONNECT_HASH/);
    assert.match(ux, /"#kiorly-connect"/);
    assert.match(ux, /integrations/);
  });
  it("the UI and the API both use /v1/kiorly-connect", () => {
    const connect = readFileSync(join(here, "connect-ui.js"), "utf8");
    assert.match(connect, /"\/v1\/kiorly-connect"/);
    const http = readFileSync(apiHttp, "utf8");
    assert.match(http, /"\/v1\/kiorly-connect"/);
  });
});
