// The web container's nginx template: the brand fonts are served as font/ttf without replacing the MIME map of anything else (kx-test, 4 Dec 2026:
// Jost_*.ttf came back as application/octet-stream because nginx's mime.types has no ttf entry).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const conf = readFileSync(new URL("../ops/web/nginx.conf.template", import.meta.url), "utf8");
test("ttf gets font/ttf through a nested location with an empty types map; no other types block replaces the MIME map", () => {
  const app = /location \/app\/ \{([\s\S]*?)\n  \}/.exec(conf)?.[1] ?? "";
  assert.match(app, /location ~\* \\\.ttf\$ \{ types \{ \} default_type font\/ttf; \}/, "nested ttf location inside /app/");
  const nested = /location ~\* \\\.ttf\$ \{([^}]*\{[^}]*\}[^}]*)\}/.exec(app)?.[1] ?? "";
  assert.doesNotMatch(nested, /add_header/, "the nested location sets no header of its own, so it inherits the security headers");
  const typesBlocks = conf.match(/types \{[^}]*\}/g) ?? [];
  assert.deepEqual(typesBlocks, ["types { }"], "only the empty map in the ttf location");
});
