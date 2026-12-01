import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { Metrics } from "../src/metrics.ts";
import { createWorld, buildSite, ok, who } from "./helpers.ts";

const rules = readFileSync(join(import.meta.dirname, "../ops/alerts.yml"), "utf8");
const main = readFileSync(join(import.meta.dirname, "../src/main.ts"), "utf8");

test("every metric an alert rule uses is exposed by the server, and every alert names a runbook section that exists", () => {
  const used = new Set([...rules.matchAll(/\b(kd_[a-z_]+?)(?:_bucket|_total)?\b(?=[{\s\[)>=]|$)/g)].map((m) => m[1]!));
  const m = new Metrics(); m.observe("GET", "/x", 200, 10); const out = m.render({}) + "\n" + [...main.matchAll(/\b(kd_[a-z_]+)\b/g)].map((x) => `${x[1]} 1`).join("\n");
  for (const name of used) assert.ok(out.includes(name), `alert rule uses ${name}, which /metrics does not expose`);
  const runbook = readFileSync(join(import.meta.dirname, "../Docs/RUNBOOKS.md"), "utf8").toLowerCase();
  for (const a of rules.matchAll(/runbook: "Docs\/RUNBOOKS\.md#([a-z-]+)"/g)) assert.ok(runbook.includes(`{#${a[1]}}`) || runbook.includes(`## ${a[1]!.replace(/-/g, " ")}`) || runbook.includes(`(${a[1]})`) || runbook.includes(`id="${a[1]}"`), `runbook section ${a[1]} is missing`);
  assert.equal([...rules.matchAll(/- alert:/g)].length >= 9, true);
});

test("the demo seed runs twice against a fresh database without error and produces a usable clinic", async () => {
  const w = await createWorld();
  try {
    const env = { ...process.env, DATABASE_URL: `${(process.env.KD_TEST_ADMIN_URL ?? "postgres://postgres:postgres@localhost:5433/postgres").replace(/\/[^/]*$/, "")}/${w.dbName}`, KD_TOKEN_SECRET: "s".repeat(40), NODE_ENV: "test" };
    for (let i = 0; i < 2; i++) { const r = spawnSync(process.execPath, [join(import.meta.dirname, "../scripts/seed-demo.ts")], { env, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /seeded/); }
    const adm = { ...who.admin("demo-dental"), permissions: ["dental.view", "dental.admin", "dental.billing.view", "dental.front_desk"] };
    const d = ok(await w.call(adm, "GET", "/v1/dashboard")); assert.ok(d.recalls.open >= 1); const pts = ok(await w.call(adm, "GET", "/v1/patients")).patients; assert.equal(pts.length, 5);
    assert.equal(ok(await w.call(adm, "GET", "/v1/audit")).chainValid, true);
    const prod = spawnSync(process.execPath, [join(import.meta.dirname, "../scripts/seed-demo.ts")], { env: { ...env, NODE_ENV: "production" }, encoding: "utf8" }); assert.notEqual(prod.status, 0, "the seed refuses to run in production");
  } finally { await w.close(); }
  void buildSite;
});
