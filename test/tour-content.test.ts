// OB-32: the Radiology tour describes the deployed build. Every step targets an element of index.html, every feature key is a manifest flag (steps of a
// switched-off feature are skipped at run time), every text key exists in English and Arabic, and the shared module ships in the KVF tarball.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { radiologyManifest } from "../packages/radiology-domain/src/manifest.ts";
import { RADIOLOGY_TOUR, radiologyRoleOf } from "../apps/web/public/tour-content.js";

const pub = (f: string) => readFileSync(new URL(`../apps/web/public/${f}`, import.meta.url), "utf8");
const html = pub("index.html"), app = pub("app.js");
const flags = new Set(radiologyManifest.featureFlags.map((f) => f.key));
const has = (lang: "en" | "ar", key: string) => {
  // the dictionary blocks are Object.assign(T.en, {...}) / Object.assign(T.ar, {...}) literals; the key must appear inside a block of that language
  const blocks = [...app.matchAll(new RegExp(`Object\\.assign\\(T\\.${lang}, \\{([\\s\\S]*?)\\n\\}\\);`, "g"))].map((m) => m[1]).join("\n");
  return new RegExp(`(^|[\\s,{])${key}:`).test(blocks);
};

test("every role path has items and steps; targets exist in this build; features are manifest flags; texts exist in EN and AR", () => {
  assert.deepEqual(RADIOLOGY_TOUR.order, ["owner", "admin", "reception", "technician", "radiologist", "finance"]);
  for (const role of RADIOLOGY_TOUR.order) {
    const p = (RADIOLOGY_TOUR.roles as Record<string, any>)[role];
    assert.ok(p.items.length && p.steps.length, `${role} has a checklist and a tour`);
    for (const s of p.steps) {
      const m = /^#([\w-]+)$/.exec(s.target) ?? /^\[data-tab="(\w+)"\]$/.exec(s.target);
      assert.ok(m, `${s.target} is an id or a tab`); assert.ok(s.target.startsWith("#") ? html.includes(`id="${m![1]}"`) : html.includes(`data-tab="${m![1]}"`), `${role}: ${s.target} exists in index.html`);
      if (s.tab) assert.ok(html.includes(`data-tab="${s.tab}"`), `${role}: tab ${s.tab} exists`);
    }
    for (const x of [...p.items, ...p.steps]) {
      if (x.feature) assert.ok(flags.has(x.feature), `${role}: ${x.feature} is a manifest flag`);
      for (const k of [x.text, x.hint, x.title, x.body, p.label].filter(Boolean)) for (const lang of ["en", "ar"] as const) assert.ok(has(lang, k), `${k} exists in ${lang}`);
    }
  }
  for (const k of ["tourHelp", "tourChecklist", "tourStart", "tourNext", "tourBack", "tourFinish", "tourSkip", "tourHide", "tourRole", "tourGo", "tourDone", "tourProgress"]) for (const lang of ["en", "ar"] as const) assert.ok(has(lang, k), `${k} (${lang})`);
});

test("default path from permissions", () => {
  const can = (ps: string[]) => (p: string) => ps.includes(p);
  assert.equal(radiologyRoleOf(can(["radiology.admin"])), "owner"); assert.equal(radiologyRoleOf(can(["radiology.sign"])), "radiologist");
  assert.equal(radiologyRoleOf(can(["radiology.acquire"])), "technician"); assert.equal(radiologyRoleOf(can(["radiology.finance.view"])), "finance"); assert.equal(radiologyRoleOf(can([])), "reception");
});

test("the shared tour module ships in the KVF tarball", () => { assert.match(readFileSync(new URL("../scripts/pack-kvf.ts", import.meta.url), "utf8"), /"kiorly-tour\.js"/); });
