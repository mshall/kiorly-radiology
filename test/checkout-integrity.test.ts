import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Kiorly Pay threat 5 (checkout script integrity) for the Radiology and Dental staff web apps, where billing, payment links and online payments live in one
 * document per app: no inline script, no inline event handler, no third-party script anywhere in the shipped pages, and the policy the API and the container
 * send stays strict (scripts from this origin only, no forms posted anywhere, no base or framing tricks).
 */
const root = new URL("..", import.meta.url).pathname;
const apps = [["Radiology", "apps/web/public", "apps/api/src/http.ts", "apps/web/Dockerfile"], ["Dental", "apps/dental-web/public", "apps/dental-api/src/http.ts", "apps/dental-web/Dockerfile"]] as const;
const files = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === "fonts" ? [] : files(join(dir, e.name))) : [join(dir, e.name)]));

for (const [name, pub, http, docker] of apps) {
  test(`${name}: shipped pages have no inline script, no inline handler and no third-party script`, () => {
    const html = files(pub).filter((f) => f.endsWith(".html"));
    assert.ok(html.length > 0);
    for (const f of html) {
      const s = readFileSync(join(root, f), "utf8");
      const inline = [...s.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].filter((m) => m[1]!.trim());
      assert.deepEqual(inline.map((m) => m[0].slice(0, 60)), [], `${f}: inline script`);
      assert.doesNotMatch(s.replace(/<script[\s\S]*?<\/script>/gi, ""), /\son[a-z]+\s*=\s*["']/i, `${f}: inline event handler`);
      for (const m of s.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/gi)) assert.doesNotMatch(m[1]!, /^(https?:)?\/\//i, `${f}: third-party script ${m[1]}`);
    }
    for (const f of files(pub).filter((x) => x.endsWith(".js"))) assert.doesNotMatch(readFileSync(join(root, f), "utf8"), /\beval\(|new Function\(/, `${f}: dynamic code`);
  });
  test(`${name}: the API and the container send a strict policy (script-src 'self' only, form-action 'none', base-uri 'none', frame-ancestors 'none')`, () => {
    const policies = [...readFileSync(join(root, http), "utf8").matchAll(/"(default-src 'none'; script-src[^"]*)"/g)].map((m) => m[1]!);
    const dockerCsp = /WEB_CSP="([^"]*)"/.exec(readFileSync(join(root, docker), "utf8"))?.[1];
    assert.ok(policies.length >= 1 && dockerCsp, "policy found");
    for (const p of [...policies, dockerCsp!]) {
      const script = /script-src ([^;]*)/.exec(p)![1]!.trim();
      assert.equal(script, "'self'", `script-src is ${script}`);
      for (const d of ["default-src 'none'", "form-action 'none'", "base-uri 'none'", "frame-ancestors 'none'"]) assert.ok(p.includes(d), `${d} missing in ${p}`);
      assert.doesNotMatch(p, /unsafe-inline|unsafe-eval/);
    }
  });
}
