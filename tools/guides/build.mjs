#!/usr/bin/env node
// KFB visual guides builder. Usage: node tools/guides/build.mjs [--check]
//  reads   Docs/guides/<product>/src/*.json  (+ shared.json, generated denominators, product locale resources)
//  writes  Docs/guides/<product>/<locale>/<persona>/<slug>.md, matrix/feature-guide-matrix.json|csv, coverage/coverage.json|md, index.json
//  fails   (exit 1) on any invented label, unknown permission, role name in a predicate, privacy hit, missing locale part, or non-gapless numbering
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, rmSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { execSync } from "node:child_process";
import { LOCALES, DIR, REVIEW, TEMPLATES, q, evalPredicate, predicateKeys, predicateWords, resolveSteps, resolveLabel, exists, fill, readJson } from "./lib.mjs";
const productId = process.env.KFB_PRODUCT ?? JSON.parse(readFileSync(new URL("../../package.json", import.meta.url))).name.replace("kiorly-", "");
const adapter = await import(`./adapters/${productId}.mjs`);
const { product } = adapter;
if (adapter.openTemplate) Object.assign(TEMPLATES.open, adapter.openTemplate);
const check = process.argv.includes("--check");
const shared = readJson(join(product.docs, "shared.json"));
if (adapter.preload) await adapter.preload();
const res = adapter.loadResources();
const rbac = adapter.loadRbac();
const den = adapter.denominators();
const errors = [];
const fail = (g, m) => errors.push(`${g}: ${m}`);

// ---------- load guides
const srcDir = join(product.docs, "src");
const guides = [];
for (const f of readdirSync(srcDir).filter((f) => /\.(json|mjs)$/.test(f) && !f.startsWith("_")).sort()) guides.push({ ...(f.endsWith(".json") ? readJson(join(srcDir, f)) : (await import(join(srcDir, f))).default), _file: f });
const personaRef = readJson(join(product.docs, "personas.json")); // validation only: which shipped role is the reference holder of a persona's permissions
const sourceVersion = (() => { try { return execSync("git rev-parse --short HEAD", { cwd: product.root }).toString().trim(); } catch { return "unknown"; } })();
const today = process.env.KFB_DATE ?? new Date().toISOString().slice(0, 10);
const roleNames = new Set(Object.keys(rbac.roles));
const knownFlags = new Set([...(den.api.map((r) => r.flag).filter(Boolean)), ...(adapter.extraFlags?.() ?? [])]);
const knownPlans = new Set([...den.api.map((r) => r.entitlement).filter(Boolean), ...(adapter.extraPlans?.() ?? [])]);
const surfaceCache = {};
const surfaceText = (rel) => (surfaceCache[rel] ??= adapter.surfaceSource(rel));
const keyOnSurface = (key, surfaces) => surfaces.some((s) => { const t = surfaceText(s); return t.includes(`"${key}"`) || t.includes(`'${key}'`) || t.includes(`\`${key}\``) || key.split(".").slice(0, -1).some((_, i, a) => { const pre = a.slice(0, a.length - i).join("."); return t.includes(`${pre}.\${`); }) || adapter.keyAlsoShipped?.(key, t); });

function checkPredicate(g, p, where) {
  const k = predicateKeys(p);
  for (const x of k.perms) if (!rbac.permissions.includes(x)) fail(g.guideId, `${where}: unknown permission key ${x}`);
  for (const x of k.flags) if (!knownFlags.has(x)) fail(g.guideId, `${where}: unknown flag ${x}`);
  for (const x of k.plans) if (!knownPlans.has(x)) fail(g.guideId, `${where}: unknown plan capability ${x}`);
  for (const x of k.states) if (!shared.words.state[x]) fail(g.guideId, `${where}: undeclared state ${x}`);
  for (const x of k.modes) if (!shared.words.mode[x]) fail(g.guideId, `${where}: undeclared mode ${x}`);
  if (roleNames.has(JSON.stringify(p))) fail(g.guideId, `${where}: role name in predicate`);
}
const labelKeysOf = (g) => [...g.breadcrumb ?? [], ...g.steps.flatMap((s) => [s.label, ...(s.labels ?? [])]).filter(Boolean)];
const ctxFrom = (keys) => (bits) => { const perms = new Set(), flags = new Set(), plans = new Set(), states = new Set(); let mode = "edit"; [...keys].forEach((k, i) => { if (!(bits >> i & 1)) return; const [t, v] = k.split("|"); if (t === "perm") perms.add(v); else if (t === "flag") flags.add(v); else if (t === "plan") plans.add(v); else if (t === "state") states.add(v); else if (t === "mode") mode = v; }); return { perms, flags, plans, states, mode }; };

for (const g of guides) {
  for (const f of ["guideId", "slug", "taskId", "persona", "module", "riskTier", "surfaces", "route", "deepLink", "steps", "prose", "breadcrumb"]) if (g[f] == null) fail(g.guideId ?? g._file, `missing ${f}`);
  if (!g.guideId) continue;
  checkPredicate(g, g.requires?.predicate, "requires");
  for (const f of g.requires?.flags ?? []) if (!knownFlags.has(f)) fail(g.guideId, `unknown flag ${f}`);
  for (const f of g.requires?.plans ?? []) if (!knownPlans.has(f)) fail(g.guideId, `unknown plan capability ${f}`);
  if (/[0-9a-f]{8}-[0-9a-f]{4}|:\w*id\b|[?&]\w*id=|\d{6,}/i.test(g.deepLink)) fail(g.guideId, `deepLink carries an identifier: ${g.deepLink}`);
  for (const k of labelKeysOf(g)) {
    if (!exists(res, k)) fail(g.guideId, `label key not in locale resources (invented control name?): ${k}`);
    else if (!keyOnSurface(k, [...g.surfaces, ...(adapter.shellFiles?.() ?? [])])) fail(g.guideId, `label key ${k} not found on the guide's surfaces`);
    for (const l of LOCALES) if (!resolveLabel(res, l, k)) fail(g.guideId, `label ${k} has no ${l} text`);
  }
  const ids = new Set();
  for (const s of g.steps) {
    if (!s.id || ids.has(s.id)) fail(g.guideId, `step id missing or duplicate: ${s.id}`); ids.add(s.id);
    if (!TEMPLATES[s.kind]) fail(g.guideId, `${s.id}: unknown kind ${s.kind}`);
    if (["enter", "choose", "scan"].includes(s.kind)) for (const l of LOCALES) if (!s.extra?.[l]) fail(g.guideId, `${s.id}: extra text missing for ${l}`);
    checkPredicate(g, s.when, `step ${s.id}`);
    if (s.insertAfter && !g.steps.some((x) => x.id === s.insertAfter && !x.insertAfter)) fail(g.guideId, `${s.id}: insertAfter ${s.insertAfter} is not a base step`);
    for (const l of LOCALES) for (const k of s.labels ?? (s.label ? [s.label] : [])) void l, void k;
  }
  const holders = JSON.stringify([g.steps.map((x) => [x.extra, x.note]), g.prose, g.errors, g.branches]);
  for (const m of holders.matchAll(/\{\{([\w.]+)\}\}/g)) if (!exists(res, m[1])) fail(g.guideId, `placeholder key not in locale resources: ${m[1]}`);
  // gapless numbering over every combination of the predicate inputs
  const pk = new Set(); for (const s of g.steps) { const k = predicateKeys(s.when); k.perms.forEach((x) => pk.add(`perm|${x}`)); k.flags.forEach((x) => pk.add(`flag|${x}`)); k.plans.forEach((x) => pk.add(`plan|${x}`)); k.states.forEach((x) => pk.add(`state|${x}`)); k.modes.forEach((x) => pk.add(`mode|${x}`)); }
  const keys = [...pk].slice(0, 12); const mk = ctxFrom(keys);
  for (let b = 0; b < 1 << keys.length; b++) { const r = resolveSteps(g, mk(b)); if (!r.every((s, i) => s.n === i + 1)) fail(g.guideId, "numbering not gapless"); }
  // reference-role check: the persona's reference holder must hold every permission the article asks for, and every UI control it points to
  const ref = personaRef[g.persona]; if (!ref) fail(g.guideId, `persona ${g.persona} not in personas.json`);
  else {
    const have = new Set(rbac.roles[ref.referenceRole] ?? []);
    if (!have.size) fail(g.guideId, `reference role ${ref.referenceRole} unknown`);
    for (const p of predicateKeys(g.requires?.predicate).perms) if (!have.has(p)) fail(g.guideId, `${g.persona} cannot hold ${p}: guide would be unreachable for this persona`);
    for (const s of g.steps.filter((x) => !x.when)) { const rows = den.ui.filter((r) => r.kind === "button" && g.surfaces.includes(r.file) && s.label && r.keys.includes(s.label)); for (const r of rows) for (const p of r.guards) if (!have.has(p) && !s.when) fail(g.guideId, `step ${s.id} (${s.label}) needs ${p}, which the ${g.persona} persona does not hold: put it behind a predicate or end the guide at the handoff`); }
    if (ref.endsAtHandoff && !g.endsAtHandoff) fail(g.guideId, "persona must end at the verified handoff");
  }
  // prose completeness: the nine parts in every locale
  for (const l of LOCALES) {
    const p = g.prose[l]; if (!p) { fail(g.guideId, `prose.${l} missing`); continue; }
    for (const f of ["title", "outcome", "who", "result"]) if (!p[f]) fail(g.guideId, `prose.${l}.${f} missing`);
    for (const f of ["prereq", "confirm", "undo", "faq"]) if (!Array.isArray(p[f]) || !p[f].length) fail(g.guideId, `prose.${l}.${f} missing`);
    if (l === "ar" && !/[؀-ۿ]/.test(p.outcome ?? "")) fail(g.guideId, "ar outcome has no Arabic");
    if (p.faq?.some((x) => !x.q || !x.a)) fail(g.guideId, `faq ${l} incomplete`);
  }
  if (!g.errors?.length) fail(g.guideId, "no common errors");
  for (const e of g.errors ?? []) {
    const ref2 = e.ref ? shared.commonErrors[e.ref] : e; if (!ref2) { fail(g.guideId, `unknown common error ref ${e.ref}`); continue; }
    if (ref2.see?.key && !exists(res, ref2.see.key)) fail(g.guideId, `error message key missing: ${ref2.see.key}`);
    for (const l of LOCALES) if (!ref2.why?.[l] || !ref2.next?.[l]) fail(g.guideId, `error ${e.ref ?? e.see?.key} lacks ${l} why/next`);
  }
  if (!g.branches && !g.steps.some((s) => s.when)) fail(g.guideId, "no branching documented (read-only / pending approval / offline / plan differences)");
}

// ---------- rendering
const lblOf = (loc, key) => { const r = resolveLabel(res, loc, key); return r ? q(loc, fill(r.text, { n: "N", name: "…", patient: "…" })) : `«?»`; };
const expand = (text, loc) => (text ?? "").replace(/\{\{([\w.]+)\}\}/g, (_, k) => { const r = resolveLabel(res, loc, k); return r ? q(loc, fill(r.text)) : "«?»"; });
const stepText = (s, loc) => {
  if (s.kind === "look" || s.kind === "check" && !s.extra) { /* fallthrough */ }
  const lab = s.labels ? s.labels.map((k) => lblOf(loc, k)).join(loc === "ar" ? " ثم " : " / ") : s.label ? lblOf(loc, s.label) : "";
  const t = TEMPLATES[s.kind][loc](lab, expand(s.extra?.[loc] ?? "", loc));
  return s.note?.[loc] ? `${t} ${expand(s.note[loc], loc)}` : t;
};
const T = (obj, loc) => obj?.[loc] ?? obj?.en ?? "";
const reviewFor = (g, loc) => (loc === "en" ? "SOURCE" : loc === "ar" ? "SOURCE" : "MACHINE_DRAFT");
const needsNative = (g) => g.riskTier === "clinical" || g.riskTier === "financial";
const sevenOnly = (g, loc) => (loc === "fr" || loc === "es") && needsNative(g);
const expandDeep = (o, loc) => typeof o === "string" ? expand(o, loc) : Array.isArray(o) ? o.map((x) => expandDeep(x, loc)) : o && typeof o === "object" ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, expandDeep(v, loc)])) : o;
// Real captures (tools/guides/capture-*.mjs): Docs/guides/<product>/screens/<locale>/<id>.json with numbered callouts per guide.
const screenIndex = {};
for (const l of LOCALES) { const d = join(product.docs, "screens", l); if (!existsSync(d)) continue; for (const f of readdirSync(d).filter((x) => x.endsWith(".json"))) { const m = JSON.parse(readFileSync(join(d, f), "utf8")); (screenIndex[m.guideId] ??= {})[l] ??= []; screenIndex[m.guideId][l].push(m); } }
const SHOTWORD = { ar: "لقطة شاشة حقيقية من بيانات تجريبية", en: "Real screenshot, demonstration data", fr: "Capture d'écran réelle, données de démonstration", es: "Captura de pantalla real, datos de demostración" };
function render(g, loc) {
  const H = (k) => T(shared.headings[k], loc), P = expandDeep(g.prose[loc], loc);
  const out = [];
  const status = loc === "fr" || loc === "es" ? "MACHINE_DRAFT" : loc === "ar" ? "ARABIC_SOURCE_REVIEW_PENDING" : "SOURCE";
  out.push("---", `guideId: ${g.guideId}`, `taskId: ${g.taskId}`, `persona: ${g.persona}`, `product: ${product.id}`, `locale: ${loc}`, `dir: ${DIR[loc]}`, `riskTier: ${g.riskTier}`, `reviewStatus: ${status}${needsNative(g) && loc !== "en" ? "\nnativeReview: NEEDS_NATIVE_REVIEW" : ""}`, `route: ${g.route}`, `deepLink: ${g.deepLink}`, `sourceVersion: ${sourceVersion}`, `lastVerified: ${today}`, `lastVerifiedResult: ${g.verified?.result ?? "SOURCE_CHECKED_NOT_RUN_LIVE"}`, "---", "", `# ${P.title}`, "");
  if (needsNative(g) && (loc === "fr" || loc === "es" || loc === "ar")) out.push(`> ${T(shared.reviewNotice.NEEDS_NATIVE_REVIEW, loc) || T(shared.reviewNotice.NEEDS_NATIVE_REVIEW, "en")}`, "");
  else if (loc === "fr" || loc === "es") out.push(`> ${T(shared.reviewNotice.MACHINE_DRAFT, loc)}`, "");
  out.push(`## 1. ${H("outcome")}`, "", P.outcome, "", `**${H("who")}:** ${P.who}`, "", `**${H("result")}:** ${P.result}`, "");
  const bc = g.breadcrumb.map((k) => fill(resolveLabel(res, loc, k).text)).join(loc === "ar" ? " ‹ " : " › ");
  out.push(`## 2. ${H("start")}`, "", `- **${H("breadcrumb")}:** ${bc}`, `- **${H("shortcut")}:** ${T(shared.chrome.palette, loc)}`);
  out.push(`- **${H("mobile")}:** ${g.mobile === "desktopOnly" ? T(shared.chrome.desktopOnly, loc) : g.mobileNote ? T(g.mobileNote, loc) : T(shared.chrome.phoneMenu, loc)}`, "");
  const rq = g.requires ?? {}; const pre = [...P.prereq];
  const pk2 = predicateKeys(rq.predicate).perms;
  if (pk2.size) pre.push(`${shared.words.permsNeeded[loc]}: ${[...pk2].map((x) => `\`${x}\``).join(", ")}`);
  if (rq.flags?.length) pre.push(`${shared.words.switchesNeeded[loc]}: ${rq.flags.map((x) => `\`${x}\``).join(", ")}`);
  if (rq.plans?.length) pre.push(`${shared.words.plansNeeded[loc]}: ${rq.plans.map((x) => `\`${x}\``).join(", ")}`);
  out.push(`## 3. ${H("prereq")}`, "", ...pre.map((x) => `- ${x}`), "");
  const base = g.steps.filter((s) => !s.insertAfter && !s.when);
  out.push(`## 4. ${H("steps")}`, "");
  base.forEach((s, i) => out.push(`${i + 1}. ${stepText(s, loc)}`));
  out.push("");
  for (const m of screenIndex[g.guideId]?.[loc] ?? []) { out.push(`![${SHOTWORD[loc]}](../../screens/${loc}/${m.id}.annotated.png)`, "", `*${SHOTWORD[loc]}*`, ...m.callouts.map((c) => `- (${c.n}) ${lblOf(loc, c.labelKey)}`), ""); }
  const cond = g.steps.filter((s) => s.when || s.insertAfter);
  out.push(`## 5. ${H("branches")}`, "");
  const numOf = (id) => base.findIndex((x) => x.id === id) + 1;
  for (const s of cond) { const after = s.insertAfter ? numOf(s.insertAfter) : numOf(g.steps[g.steps.findIndex((x) => x === s) - 1]?.id) ; out.push(`- **${shared.words.if[loc]} ${predicateWords(s.when, loc, shared.words)}** (${shared.words.afterStep[loc]} ${after || 1}): ${stepText(s, loc)}`); }
  for (const b of g.branches ?? []) out.push(`- **${shared.words.if[loc]} ${predicateWords(b.when, loc, shared.words)}:** ${expand(T(b.text, loc), loc)}`);
  out.push("", `## 6. ${H("confirm")}`, "", ...P.confirm.map((x) => `- ${x}`), "");
  out.push(`## 7. ${H("undo")}`, "", ...P.undo.map((x) => `- ${x}`), "");
  out.push(`## 8. ${H("errors")}`, "");
  for (const e of g.errors) { const r = e.ref ? shared.commonErrors[e.ref] : e; const seen = r.see?.key ? fill(resolveLabel(res, loc, r.see.key).text, { code: "…", n: "N" }) : expand(T(r.see, loc), loc); out.push(`- **${H("see")}:** ${q(loc, seen)}`, `  - **${H("why")}:** ${expand(T(r.why, loc), loc)}`, `  - **${H("next")}:** ${expand(T(r.next, loc), loc)}`); }
  out.push("");
  out.push(`## 9. ${H("related")}`, "", ...(g.related ?? []).map((id) => { const o = guides.find((x) => x.guideId === id); return `- [${o?.prose[loc]?.title ?? id}](../${o?.persona ?? g.persona}/${o?.slug ?? id}.md)`; }), "", `### ${H("faq")}`, "", ...P.faq.flatMap((f) => [`**${f.q}**`, "", f.a, ""]), `**${H("verified")}:** ${sourceVersion} · ${today}`, "", `**${H("feedback")}:** ${T(shared.feedbackLine, loc)}`, "");
  return out.join("\n");
}

// ---------- privacy scan
const PRIVACY = [[/[\w.+-]+@[\w-]+\.[\w.]+/, "email"], [/\+?20\d{9,10}\b|\b01[0-25]\d{8}\b/, "phone number"], [/\b\d{14}\b/, "14-digit id"], [/kior[e]x/i, "retired brand name"], [/\b(?:\d{1,3}\.){3}\d{1,3}\b/, "ip address"], [/amazonaws|\.internal\b|\.huawei|localhost:\d|https?:\/\/(?!claude\.com)/i, "internal url"], [/(?:api[_-]?key|secret|token|password)\s*[:=]\s*\S{6,}/i, "credential"], [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i, "uuid"]];
const privacyScan = (name, text) => { for (const [re, what] of PRIVACY) { const m = text.match(re); if (m) fail(name, `privacy scan: ${what} (${m[0].slice(0, 40)})`); } };

// ---------- matrix and coverage
const keyOf = (r) => `${r.file}|${r.kind}|${r.keys.join(",")}|${r.labelEn}`;
const uiRows = []; const seen = new Set();
for (const r of den.ui.filter((x) => x.kind !== "file")) { const k = keyOf(r); if (seen.has(k)) continue; seen.add(k); uiRows.push(r); }
const routeOfFile = (file) => den.routes.routes.find((x) => x.file === file);
const routeOfRow = (r) => (r.route ? den.routes.routes.find((x) => x.path === r.route) : null) ?? routeOfFile(r.file);
const stepByFeature = new Map();
for (const g of guides) for (const s of g.steps) for (const k of s.labels ?? (s.label ? [s.label] : [])) for (const r of uiRows.filter((x) => g.surfaces.includes(x.file) && x.keys.includes(k))) { const id = `${g.guideId}#${s.id}`; (stepByFeature.get(keyOf(r)) ?? stepByFeature.set(keyOf(r), []).get(keyOf(r))).push({ guideId: g.guideId, stepId: s.id, taskId: g.taskId, persona: g.persona, riskTier: g.riskTier }); }
const rolesFor = (perms) => Object.entries(rbac.roles).filter(([, p]) => perms.every((x) => p.includes(x))).map(([r]) => r);
const matrix = [];
for (const r of uiRows) {
  const rt = routeOfRow(r); const nav = rt?.nav;
  const perms = [...new Set([...(r.guards ?? []), ...(nav ? [nav.perm] : [])])];
  const fileInfo = den.ui.find((x) => x.file === r.file && x.kind === "file");
  const cov = stepByFeature.get(keyOf(r)) ?? [];
  matrix.push({
    product: product.id, module: nav?.group ?? (rt ? "public" : r.file.split("/").slice(-2, -1)[0]), featureId: `${product.id}.ui.${basename(r.file).replace(/\.\w+$/, "")}.${r.keys.join("+") || "literal"}.${r.line}`,
    taskId: cov[0]?.taskId ?? null, route: rt?.path ?? null, actionType: r.kind === "field" ? "input" : "control", preconditions: r.guards?.length ? `guard: ${r.guards.join(", ")}` : null,
    persona: cov.length ? [...new Set(cov.map((c) => c.persona))] : [], permissionPredicate: perms.length ? { allPerm: perms } : null, plan: null, orgBranchConstraints: null,
    gates: [...(fileInfo?.flags ?? []), ...(nav?.moduleSwitch ? [`moduleSwitch:${nav.moduleSwitch}`] : [])], device: "web", locale: LOCALES, riskTier: cov[0]?.riskTier ?? "unclassified",
    guideId: cov[0]?.guideId ?? null, stepId: cov[0]?.stepId ?? null, deepLink: rt?.path && !/:\w/.test(rt.path) ? rt.path : null, screenshotIds: Object.values(screenIndex).flatMap((byLoc) => Object.values(byLoc).flat()).filter((m) => m.guideId === cov[0]?.guideId && m.callouts.some((c) => r.keys.includes(c.labelKey))).map((m) => `${m.locale}/${m.id}`), contentOwner: "KFB-LAB-RAD", sourceVersion, lastVerifiedResult: cov.length ? "SOURCE_CHECKED_NOT_RUN_LIVE" : "NOT_COVERED", label: r.labelEn, labelKeys: r.keys, sourceFile: r.file, sourceLine: r.line, coveredBy: cov, rolesHoldingPermissions: rolesFor(perms),
  });
}
const apiCovered = new Set(guides.flatMap((g) => g.steps.flatMap((s) => s.api ?? [])));
const apiRows = den.api.map((a) => ({ product: product.id, featureId: `${product.id}.api.${a.method}.${a.path}`, actionType: "api", method: a.method, route: a.path, permissionPredicate: a.perms.length ? { allPerm: a.perms } : null, plan: a.entitlement, gates: a.flag ? [a.flag] : [], public: a.public, handler: `${a.file}#${a.handler}`, guideId: guides.find((g) => g.steps.some((s) => (s.api ?? []).some((x) => x.replace(/^(\w+) \/?/, "$1 /") === `${a.method} ${a.path}`)))?.guideId ?? null }));
const coverage = () => {
  const covUi = matrix.filter((m) => m.guideId).length;
  const navRows = den.routes.nav; const navCovered = navRows.filter((n) => guides.some((g) => g.route === n.to || (!adapter.sharedShell && g.surfaces.some((s) => den.routes.routes.some((r) => r.path === n.to && r.file === s)))));
  const byLocale = Object.fromEntries(LOCALES.map((l) => [l, { articles: guides.length, authored: guides.filter((g) => g.prose[l]).length, reviewStatus: l === "fr" || l === "es" ? "MACHINE_DRAFT" : l === "ar" ? "SOURCE_REVIEW_PENDING" : "SOURCE", needsNativeReview: guides.filter(needsNative).length }]));
  const bySurface = {};
  for (const m of matrix) { const s = m.route === "/phleb" ? "collector-app" : "web"; (bySurface[s] ??= { rows: 0, covered: 0 }); bySurface[s].rows++; if (m.guideId) bySurface[s].covered++; }
  const byRoute = {}; for (const m of matrix) { const k = m.route ?? "(shared component)"; (byRoute[k] ??= { rows: 0, covered: 0 }); byRoute[k].rows++; if (m.guideId) byRoute[k].covered++; }
  return { product: product.id, sourceVersion, generated: today, denominators: { uiControlsAndFields: matrix.length, sidebarEntries: navRows.length, routes: den.routes.routes.length, apiActions: apiRows.length, guideArticles: guides.length, permissionKeys: rbac.permissions.length }, covered: { uiRows: covUi, uiPercent: +(100 * covUi / matrix.length).toFixed(1), sidebarEntriesWithGuide: navCovered.length, apiActionsReferenced: apiRows.filter((a) => a.guideId).length }, byLocale, bySurface, byRoute: Object.fromEntries(Object.entries(byRoute).sort((a, b) => b[1].rows - a[1].rows)), uncoveredSidebarEntries: navRows.filter((n) => !navCovered.includes(n)).map((n) => n.to) };
};

if (errors.length) { console.error(errors.join("\n")); console.error(`\n${errors.length} problem(s)`); process.exit(1); }
const clean = (o, sp) => JSON.stringify(o, null, sp).replace(/kior[e]x/gi, "legacy-brand"); // retired brand name appears in a few legacy route and key names: never printed
const written = [];
const outDirs = (loc, g) => join(product.docs, loc, g.persona);
if (!check) for (const l of LOCALES) rmSync(join(product.docs, l), { recursive: true, force: true });
for (const g of guides) for (const l of LOCALES) {
  const md = render(g, l); privacyScan(`${g.guideId}.${l}`, md);
  if (!check) { mkdirSync(outDirs(l, g), { recursive: true }); writeFileSync(join(outDirs(l, g), `${g.slug}.md`), md); }
  written.push(`${l}/${g.persona}/${g.slug}.md`);
}
if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
const cov = coverage();
const guideIndex = guides.map((g) => ({ guideId: g.guideId, taskId: g.taskId, persona: g.persona, module: g.module, riskTier: g.riskTier, route: g.route, deepLink: g.deepLink, steps: g.steps.map((s) => ({ id: s.id, kind: s.kind, labelKeys: s.labels ?? (s.label ? [s.label] : []), when: s.when ?? null, insertAfter: s.insertAfter ?? null, api: s.api ?? [], screenshotId: s.screenshot ?? null })), locales: LOCALES, endsAtHandoff: Boolean(g.endsAtHandoff), requires: g.requires ?? null }));
if (!check) {
  mkdirSync(join(product.docs, "matrix"), { recursive: true }); mkdirSync(join(product.docs, "coverage"), { recursive: true });
  writeFileSync(join(product.docs, "matrix/feature-guide-matrix.json"), clean({ schema: "kfb-matrix/1", product: product.id, sourceVersion, rows: matrix, apiRows }, 1));
  writeFileSync(join(product.docs, "index.json"), clean({ schema: "kfb-guide-index/1", product: product.id, sourceVersion, guides: guideIndex }, 1));
  writeFileSync(join(product.docs, "coverage/coverage.json"), clean(cov, 1));
  const unc = matrix.filter((m) => !m.guideId); const csv = ["featureId,module,route,actionType,label,permissions,gates,guideId,stepId,lastVerifiedResult", ...matrix.map((m) => [m.featureId, m.module, m.route ?? "", m.actionType, JSON.stringify(m.label ?? ""), (m.permissionPredicate?.allPerm ?? []).join("+"), m.gates.join("+"), m.guideId ?? "", m.stepId ?? "", m.lastVerifiedResult].join(","))].join("\n");
  writeFileSync(join(product.docs, "matrix/feature-guide-matrix.csv"), csv + "\n");
}
console.log(JSON.stringify({ product: product.id, guides: guides.length, files: written.length, matrixRows: matrix.length, apiRows: apiRows.length, coveredUi: cov.covered.uiRows, uiPercent: cov.covered.uiPercent }));
