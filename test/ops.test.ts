import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

/** The alert rules only use metrics the API really exposes, and every runbook anchor they cite exists. */
const root = new URL("../", import.meta.url);
const rules = readFileSync(new URL("ops/alerts.yml", root), "utf8");
const http = readFileSync(new URL("apps/api/src/http.ts", root), "utf8"), ris = readFileSync(new URL("apps/api/src/ris.ts", root), "utf8");
test("every metric in the alert rules is produced by /metrics", () => {
  const used = new Set([...rules.matchAll(/\brm_[a-z_]+/g)].map((m) => m[0]));
  for (const m of used) { const gauge = m.replace(/^rm_/, ""); assert.ok(m === "rm_up" || m === "rm_http_requests_total" || m === "rm_slo_burn_rate" || ris.includes(`${gauge}:`), `${m} is not exposed`); }
  assert.ok(http.includes("rm_up 1") && http.includes("rm_http_requests_total") && http.includes("rm_slo_burn_rate"));
});
test("every runbook anchor cited by an alert exists in the runbook", (t) => {
  const path = [process.env.RAD_RUNBOOKS_PATH ?? "", new URL("../_docs/radiology/RAD_RUNBOOKS.md", root).pathname, new URL("../.wt-rad-docs/_docs/radiology/RAD_RUNBOOKS.md", root).pathname].find((x) => x && existsSync(x));
  if (!path) return t.skip("the runbook lives in the workspace repository, which is not checked out next to this one");
  const rb = readFileSync(path, "utf8"); const slug = (h: string) => h.toLowerCase().replace(/[^a-z0-9 -]/g, "").trim().replace(/ /g, "-");
  const heads = new Set([...rb.matchAll(/^#{2,3} (.+)$/gm)].map((m) => slug(m[1]!)));
  for (const m of rules.matchAll(/RAD_RUNBOOKS\.md#([a-z0-9-]+)/g)) assert.ok(heads.has(m[1]!), `runbook heading ${m[1]}`);
});
