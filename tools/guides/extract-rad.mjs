#!/usr/bin/env node
// KFB guides: Kiorly Radiology denominators, derived from shipped source and never from guides.
//  ui     index.html controls (<button>, form fields with data-i labels) plus dynamically rendered row actions btn("key") in the staff web scripts
//  api    every add("METHOD", path, handler) in apps/api/src/http.ts, with the permission found by following the handler to requirePermission
//  routes the workspace tabs (deep links are #tab names, see wireTabs in ux.js)
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
const root = new URL("../../", import.meta.url).pathname;
const pub = "apps/web/public";
const out = join(root, "Docs/guides/radiology/matrix"); mkdirSync(out, { recursive: true });
const read = (p) => readFileSync(join(root, p), "utf8");
const html = read(`${pub}/index.html`);

// ---- routes: tabs
const nav = []; const routes = [];
for (const m of html.matchAll(/<button role="tab" data-tab="(\w+)"[^>]*>[\s\S]*?<span data-i="(\w+)">([^<]*)<\/span>/g)) { const n = { to: `/app/#${m[1]}`, key: m[2], perm: null, group: "tabs", labelEn: m[3] }; nav.push(n); routes.push({ path: `/app/#${m[1]}`, component: `tab:${m[1]}`, file: `${pub}/index.html`, nav: n, public: false }); }

// ---- ui
const ui = [];
const sections = [...html.matchAll(/<section id="(\w+)"[^>]*class="panel"[\s\S]*?(?=<section id="\w+"[^>]*class="panel"|<\/main>)/g)];
for (const s of sections) {
  const tab = s[1]; const body = s[0]; const base = html.slice(0, s.index).split("\n").length;
  for (const m of body.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
    const key = (m[1].match(/data-i="(\w+)"/) ?? m[2].match(/data-i="(\w+)"/) ?? [])[1]; if (!key) continue;
    ui.push({ file: `${pub}/index.html`, route: `/app/#${tab}`, line: base + body.slice(0, m.index).split("\n").length - 1, kind: "button", keys: [key], labelEn: m[2].replace(/<[^>]*>/g, "").trim() || key, guards: [], hasHandler: true });
  }
  for (const m of body.matchAll(/<label\b[^>]*>\s*<span\b[^>]*data-i="(\w+)"[^>]*>([^<]*)<\/span>/g)) ui.push({ file: `${pub}/index.html`, route: `/app/#${tab}`, line: base + body.slice(0, m.index).split("\n").length - 1, kind: "field", keys: [m[1]], labelEn: m[2], guards: [] });
}
const jsFiles = readdirSync(join(root, pub)).filter((f) => /^(app|ris-ui|quality-ui|ops-ui|schedule|integrations|connect-ui)\.js$/.test(f));
const TABOF = { "ris-ui.js": null, "quality-ui.js": null, "ops-ui.js": "/app/#ops", "schedule.js": "/app/#schedule", "integrations.js": "/app/#integrations", "connect-ui.js": "/app/#integrations", "app.js": null };
for (const f of jsFiles) {
  const src = read(`${pub}/${f}`); const lines = src.split("\n");
  lines.forEach((ln, i) => { for (const m of ln.matchAll(/\b(?:btn|act)\("(\w+)"/g)) ui.push({ file: `${pub}/${f}`, route: TABOF[f], line: i + 1, kind: "button", keys: [m[1]], labelEn: m[1], guards: [...ln.matchAll(/can\("([\w.]+)"\)/g)].map((x) => x[1]), hasHandler: true }); });
  ui.push({ file: `${pub}/${f}`, line: 0, kind: "file", keys: [], labelEn: "", guards: [...new Set([...src.matchAll(/can\("([\w.]+)"\)/g)].map((x) => x[1]))], flags: [...new Set([...src.matchAll(/(?:flag|on)\("(radiology\.[\w.]+)"\)/g)].map((x) => x[1]))] });
}
ui.push({ file: `${pub}/index.html`, line: 0, kind: "file", keys: [], labelEn: "", guards: [], flags: [...new Set([...html.matchAll(/data-feature="([\w.]+)"/g)].map((x) => x[1]))] });

// ---- api
const src = (p) => readFileSync(join(root, "apps/api/src", p), "utf8");
const files = readdirSync(join(root, "apps/api/src")).filter((f) => f.endsWith(".ts") && !/test/.test(f));
const bodies = {}; // function name -> permission list
for (const f of files) {
  const t = src(f); const re = /(?:async\s+)?function\s+(\w+)\s*\(|^\s{2,}(?:async\s+)?(\w+)\s*\([^)]*\)\s*(?::[^{=]+)?\{/gm; const marks = []; let m;
  while ((m = re.exec(t))) marks.push({ name: m[1] ?? m[2], at: m.index });
  marks.forEach((mk, i) => { const chunk = t.slice(mk.at, marks[i + 1]?.at ?? t.length); const perms = [...new Set([...chunk.matchAll(/requirePermission\(\s*\w+\s*,\s*["']([\w.]+)["']/g)].map((x) => x[1]))]; if (perms.length) (bodies[mk.name] ??= new Set()).add(`${f}`) && (bodies[`${mk.name}::perms`] = [...new Set([...(bodies[`${mk.name}::perms`] ?? []), ...perms])]); });
}
const http = src("http.ts"); const api = [];
for (const m of http.matchAll(/add\("(GET|POST|PUT|PATCH|DELETE)",\s*"([^"]+)",\s*([^\n]*)/g)) {
  const rest = m[3]; const pub_ = /\),\s*false\)\s*;?\s*(\/\/.*)?$/.test(rest) || /,\s*false\);/.test(rest);
  const h = [...rest.matchAll(/\b(?:app|st|vertical|engagement|partner|clinical|pacs)\.(\w+)\(/g)].map((x) => x[1])[0] ?? null;
  const cand = h ? [h, `${h}Api`, h.replace(/Api$/, "")] : []; const perms = cand.map((c) => bodies[`${c}::perms`]).find(Boolean) ?? [];
  const flag = (rest.match(/flag\("(radiology\.[\w.]+)"\)/) ?? [])[1] ?? null;
  api.push({ method: m[1], path: m[2], perms, entitlement: null, flag, public: !!pub_ || /^\/(v1\/public|partner|v1\/auth)/.test(m[2]), file: "apps/api/src/http.ts", handler: h ?? "inline", permResolved: perms.length > 0 });
}
writeFileSync(join(out, "ui-actions.generated.json"), JSON.stringify(ui, null, 1).replace(/kior[e]x/gi, "legacy-brand"));
writeFileSync(join(out, "api-actions.generated.json"), JSON.stringify(api, null, 1).replace(/kior[e]x/gi, "legacy-brand"));
writeFileSync(join(out, "routes.generated.json"), JSON.stringify({ routes, nav }, null, 1).replace(/kior[e]x/gi, "legacy-brand"));
console.log("tabs", routes.length, "controls", ui.filter((u) => u.kind === "button").length, "fields", ui.filter((u) => u.kind === "field").length, "api", api.length, "api with permission", api.filter((a) => a.perms.length).length);
