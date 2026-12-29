// The SHIPPED staff web image (apps/web/Dockerfile: nginx serving /app/): every file the pages load must come back 200 from the image itself.
// Why this exists: the browser tests run the page through the API's static handler, which serves ./kiorly-i18n/* from the installed contracts package; the
// nginx image has no API, so locale.js failed to import, app.js never ran and the staff web was a blank page on kx-test (25 Dec 2026), unseen by any test.
// This test builds the real image, runs it on a private loopback port and walks the page graph the way a browser does (html src/href, then static and
// literal dynamic ES imports, recursively), asserting each URL answers 200. Skipped without docker (KX_REQUIRE_DOCKER=1 fails instead; CI sets it).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PUBLIC = `${ROOT}apps/web/public`;
const TAG = `kiorly-radiology-web-static-test:${process.pid}`;
const NAME = `kiorly-rad-web-static-${process.pid}`;

const docker = (args: string[], opts: { input?: string } = {}) => execFileSync("docker", args, { cwd: ROOT, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], ...opts }).trim();
const hasDocker = () => { try { docker(["info", "--format", "{{.ServerVersion}}"]); return true; } catch { return false; } };

/** Static `import/export ... from "x"`, side-effect `import "x"` and literal `import("x")` specifiers of one module. */
function moduleSpecifiers(src: string): string[] {
  const out = new Set<string>();
  for (const m of src.matchAll(/(?:^|[;\s}])(?:import|export)\s[^"'`;]*?\sfrom\s*["']([^"']+)["']/g)) out.add(m[1]!);
  for (const m of src.matchAll(/(?:^|[;\s}])import\s*["']([^"']+)["']/g)) out.add(m[1]!);
  for (const m of src.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) out.add(m[1]!);
  return [...out].filter((s) => s.startsWith("./") || s.startsWith("../") || s.startsWith("/"));
}
/** Same-origin sub-resources an html page asks for (script src, stylesheet/icon/preload href), without fragments, absolute URLs or data URIs. */
function htmlResources(html: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/<(?:script|img|source)\b[^>]*?\ssrc="([^"]+)"/g)) out.add(m[1]!);
  for (const m of html.matchAll(/<link\b[^>]*?\shref="([^"]+)"/g)) out.add(m[1]!);
  return [...out].filter((u) => u && !u.startsWith("#") && !u.startsWith("data:") && !/^[a-z]+:/i.test(u) && !u.startsWith("//"));
}

test("the specifier scanners see static, re-export, side-effect and literal dynamic imports", () => {
  const src = `import { a } from "./a.js";\nimport b, { c } from './b.js';\nexport { d } from "./d.js";\nimport "./side.js";\nconst x = await import("./lazy.js");\nimport e from "https://x.test/e.js";`;
  assert.deepEqual(moduleSpecifiers(src).sort(), ["./a.js", "./b.js", "./d.js", "./lazy.js", "./side.js"]);
  assert.deepEqual(htmlResources(`<script src="a.js"></script><link rel="stylesheet" href="b.css"><link href="https://f.test/x.css"><img src="data:image/png;base64,AA"><a href="x.html">`), ["a.js", "b.css"]);
});

let up = false; let base = "";
before(() => {
  if (!hasDocker()) { if (process.env.KX_REQUIRE_DOCKER) throw new Error("docker is required (KX_REQUIRE_DOCKER=1)"); return; }
  docker(["build", "-q", "-f", "apps/web/Dockerfile", "-t", TAG, "."]); // the image exactly as the release builds it (no build args needed)
  // API_UPSTREAM is only the proxy target for non-/app paths; an IP literal keeps nginx from resolving a hostname at start (there is no API here).
  docker(["run", "-d", "--name", NAME, "-p", "127.0.0.1::8080", "-e", "API_UPSTREAM=127.0.0.1:9", TAG]);
  const port = docker(["port", NAME, "8080/tcp"]).split("\n")[0]!.split(":").pop()!;
  base = `http://127.0.0.1:${port}`; up = true;
});
after(() => { try { docker(["rm", "-f", NAME]); } catch { /* not started */ } try { docker(["rmi", "-f", TAG]); } catch { /* not built */ } });

async function get(url: string): Promise<{ status: number; type: string; body: string }> {
  for (let i = 0; ; i++) {
    try { const r = await fetch(url); return { status: r.status, type: r.headers.get("content-type") ?? "", body: await r.text() }; }
    catch (e) { if (i >= 40) throw e; await new Promise((r) => setTimeout(r, 250)); } // nginx is still starting
  }
}

test("every file the staff web pages load (html, scripts, stylesheets, ES module graph) is served 200 by the shipped nginx image", async (t) => {
  if (!up) return t.skip("docker is not available");
  const seen = new Map<string, number>(); const missing: string[] = []; const wrongType: string[] = [];
  const queue = readdirSync(PUBLIC).filter((f) => f.endsWith(".html")).map((f) => `${base}/app/${f}`);
  assert.ok(queue.length > 0, "the web has html entry pages");
  while (queue.length) {
    const url = queue.pop()!;
    if (seen.has(url)) continue;
    const r = await get(url); seen.set(url, r.status);
    if (r.status !== 200) { missing.push(`${r.status} ${url.slice(base.length)}`); continue; }
    const path = url.slice(base.length);
    if (path.endsWith(".js") && !/javascript/.test(r.type)) wrongType.push(`${r.type} ${path}`); // a module with a non-JS type is refused by the browser
    const next = path.endsWith(".html") ? htmlResources(r.body) : path.endsWith(".js") ? moduleSpecifiers(r.body) : [];
    for (const spec of next) { const u = new URL(spec.split(/[?#]/)[0]!, url); if (u.origin === base && u.pathname.startsWith("/app/")) queue.push(u.href); }
  }
  assert.deepEqual(missing.sort(), [], "files the page loads but the image does not serve (the page breaks or stays blank)");
  assert.deepEqual(wrongType, []);
  for (const must of ["/app/locale.js", "/app/kiorly-i18n/i18n.js"]) assert.ok(seen.has(`${base}${must}`), `${must} is part of the walked graph`);
});

test("the image keeps the shared four-language contract under /app/kiorly-i18n/ with the chunks it imports", async (t) => {
  if (!up) return t.skip("docker is not available");
  const entry = await get(`${base}/app/kiorly-i18n/i18n.js`);
  assert.equal(entry.status, 200); assert.match(entry.type, /javascript/);
  const chunks = [...entry.body.matchAll(/chunk-[A-Z0-9]+\.js/g)].map((m) => m[0]);
  assert.ok(chunks.length > 0, "i18n.js imports shared chunks");
  for (const c of new Set(chunks)) assert.equal((await get(`${base}/app/kiorly-i18n/${c}`)).status, 200, c);
  // only the allow-listed names are exposed: no source maps, no other package files
  assert.equal((await get(`${base}/app/kiorly-i18n/i18n.js.map`)).status, 404);
  assert.equal((await get(`${base}/app/kiorly-i18n/package.json`)).status, 404);
});

test("the web Dockerfile copies the contract i18n files into the served tree (cheap check that needs no docker)", () => {
  const df = readFileSync(`${ROOT}apps/web/Dockerfile`, "utf8");
  assert.match(df, /COPY --from=\w+ \/i18n \/usr\/share\/nginx\/html\/app\/kiorly-i18n/);
  assert.match(readFileSync(`${PUBLIC}/locale.js`, "utf8"), /from "\.\/kiorly-i18n\/i18n\.js"/, "locale.js still imports the contract from ./kiorly-i18n/");
});
