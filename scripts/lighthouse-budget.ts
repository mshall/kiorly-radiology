// Lighthouse budget for the Radiology and Dental staff webs and the public report pages (UX audit, 3 Dec 2026).
// Boots both APIs on throwaway synthetic databases (same helpers as the tests), launches Playwright's Chromium with a debugging port and runs Lighthouse
// (navigation, mobile emulation with simulated throttling, the Lighthouse default) against each page. Exits 1 when any budget is broken.
//   RM_TEST_ADMIN_URL / KD_TEST_ADMIN_URL   test PostgreSQL;  KX_LIGHTHOUSE=<path to the lighthouse package> (default: a sibling kiorex-platform install)
//   KX_LIGHTHOUSE_OUT=<folder>   also writes one JSON summary there
import { createRequire } from "node:module";
import { writeFileSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";

const here = new URL(".", import.meta.url).pathname; const req = createRequire(here);
const LH = process.env.KX_LIGHTHOUSE ?? `${here}../../../kiorex-platform/node_modules/lighthouse/core/index.js`;
const pw = (() => { for (const p of ["playwright", `${here}../../../node_modules/playwright`]) { try { return req(p); } catch { /* next */ } } throw new Error("playwright is required"); })();
const lighthouse = (await import(LH)).default;

/** Budgets (mobile, simulated slow 4G and 4x CPU throttling). INP needs real interaction, so Total Blocking Time is the lab proxy for responsiveness. */
export const BUDGET = { performance: 0.9, accessibility: 1, bestPractices: 0.95, lcpMs: 2500, tbtMs: 200, cls: 0.1, scriptKb: 170, totalKb: 400 };

const free = () => new Promise<number>((r) => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => r(p)); }); });
const { createWorld: radWorld } = await import("../apps/api/test/helpers.ts");
const { buildServer } = await import("../apps/api/src/http.ts");
const { createWorld: dentalWorld } = await import("../apps/dental-api/test/helpers.ts");
const rw = await radWorld(); const rport = await free(); const rs = buildServer(rw.app, rw.tokens); await new Promise<void>((r) => rs.listen(rport, "127.0.0.1", r));
const dw = await dentalWorld();
const pages: [string, string][] = [
  ["radiology staff web (sign-in shell)", `http://127.0.0.1:${rport}/app/`],
  ["radiology public: verify a report", `http://127.0.0.1:${rport}/app/verify.html?code=AAAA-AAAA-AAAA`],
  ["radiology public: shared report", `http://127.0.0.1:${rport}/app/shared.html`],
  ["dental staff web (sign-in shell)", `${dw.base}/app/`],
];
const port = await free(); const browser = await pw.chromium.launch({ args: [`--remote-debugging-port=${port}`] });
const results: Record<string, unknown>[] = []; const broken: string[] = [];
try {
  for (const [name, url] of pages) {
    const r = await lighthouse(url, { port, output: "json", logLevel: "error", onlyCategories: ["performance", "accessibility", "best-practices"] });
    const a = r.lhr.audits; const bytes = (type: string) => Math.round(((a["resource-summary"]?.details?.items ?? []).find((x: any) => x.resourceType === type)?.transferSize ?? 0) / 1024);
    const row = { name, url: url.replace(/127\.0\.0\.1:\d+/, "localhost"), performance: r.lhr.categories.performance.score, accessibility: r.lhr.categories.accessibility.score, bestPractices: r.lhr.categories["best-practices"].score,
      lcpMs: Math.round(a["largest-contentful-paint"].numericValue), tbtMs: Math.round(a["total-blocking-time"].numericValue), cls: Number(a["cumulative-layout-shift"].numericValue.toFixed(3)), scriptKb: bytes("script"), totalKb: bytes("total") };
    const a11yFails = r.lhr.categories.accessibility.auditRefs.filter((x: any) => x.weight > 0 && a[x.id]?.score === 0).map((x: any) => `${x.id}: ${(a[x.id].details?.items ?? []).slice(0, 2).map((i: any) => i.node?.snippet ?? "").join(" | ")}`);
    if (a11yFails.length) console.error(`${name} accessibility findings:\n  ${a11yFails.join("\n  ")}`);
    results.push(row);
    const check = (k: keyof typeof BUDGET, higherIsBetter: boolean) => { const v = row[k] as number; if (higherIsBetter ? v < BUDGET[k] : v > BUDGET[k]) broken.push(`${name}: ${k} ${v} (budget ${higherIsBetter ? ">=" : "<="} ${BUDGET[k]})`); };
    check("performance", true); check("accessibility", true); check("bestPractices", true); check("lcpMs", false); check("tbtMs", false); check("cls", false); check("scriptKb", false); check("totalKb", false);
  }
} finally { await browser.close(); rs.close(); await rw.close(); await dw.close(); }
console.table(results);
if (process.env.KX_LIGHTHOUSE_OUT) { mkdirSync(process.env.KX_LIGHTHOUSE_OUT, { recursive: true }); writeFileSync(`${process.env.KX_LIGHTHOUSE_OUT}/lighthouse-budget.json`, JSON.stringify({ budget: BUDGET, results }, null, 1)); }
if (broken.length) { console.error(`Lighthouse budget broken:\n - ${broken.join("\n - ")}`); process.exit(1); }
console.log("Lighthouse budget: all pages within budget");
