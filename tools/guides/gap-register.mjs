#!/usr/bin/env node
// KFB guides: the PRIVATE gap register (planned, launch-locked, disabled or plan-gated items that get no public guide). Written to Docs/guides/<product>/private/ (git-ignored).
// Generated from code: API actions behind a switch or plan, the manifest's launch-locked flags (radiology), and every UI row no guide covers yet.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
const root = new URL("../../", import.meta.url).pathname;
const product = process.env.KFB_PRODUCT ?? JSON.parse(readFileSync(join(root, "package.json"), "utf8")).name.replace(/^kiorly-/, "");
const docs = join(root, "Docs/guides", product); const m = JSON.parse(readFileSync(join(docs, "matrix/feature-guide-matrix.json"), "utf8"));
const gated = m.apiRows.filter((a) => a.gates.length || a.plan);
const reg = { product, generated: new Date().toISOString().slice(0, 10), note: "Private. Do not commit. Items here are not documented in public guides.", gatedApiActions: gated.map((a) => ({ featureId: a.featureId, gates: a.gates, plan: a.plan })), uncoveredUiRows: m.rows.filter((r) => !r.guideId).map((r) => ({ featureId: r.featureId, label: r.label, route: r.route })) };
if (product === "radiology") { const man = readFileSync(join(root, "packages/radiology-domain/src/manifest.ts"), "utf8"); reg.launchLockedFlags = [...man.matchAll(/\{ key: "(radiology\.[\w.]+)", description: "([^"]*)", defaultOn: (true|false), launchLocked: (true|false)/g)].filter((x) => x[3] === "false" || x[4] === "true").map((x) => ({ flag: x[1], defaultOn: x[3] === "true", launchLocked: x[4] === "true" })); }
mkdirSync(join(docs, "private"), { recursive: true }); writeFileSync(join(docs, "private/gap-register.json"), JSON.stringify(reg, null, 1));
console.log(JSON.stringify({ product, gatedApiActions: reg.gatedApiActions.length, uncoveredUiRows: reg.uncoveredUiRows.length, launchLockedFlags: reg.launchLockedFlags?.length ?? 0 }));
