// KVF brand guard: an edited official file, an extra logo, an inline-drawn mark or the wrong favicon fails; the official set passes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkBrand } from "../src/brand-guard.ts";

function site(o: { extraLogo?: boolean; inline?: boolean; favicon?: string; edit?: boolean } = {}) {
  const web = mkdtempSync(join(tmpdir(), "kvf-brand-")), brand = join(web, "brand"); mkdirSync(join(brand, "radiology"), { recursive: true });
  const files: Record<string, string> = { "radiology-lockup.svg": "<svg>L</svg>", "radiology-lockup-inverse.svg": "<svg>I</svg>", "radiology-lockup-ar.svg": "<svg>A</svg>", "radiology/favicon.svg": "<svg>F</svg>" };
  for (const [f, v] of Object.entries(files)) writeFileSync(join(brand, f), v);
  writeFileSync(join(brand, "BRAND-CHECKSUMS.json"), JSON.stringify({ files: Object.fromEntries(Object.entries(files).map(([f, v]) => [f, createHash("sha256").update(v).digest("hex")])) }));
  if (o.edit) writeFileSync(join(brand, "radiology-lockup.svg"), "<svg>redrawn</svg>");
  if (o.extraLogo) writeFileSync(join(web, "logo.svg"), "<svg/>");
  writeFileSync(join(web, "index.html"), `<html><head><link rel="icon" href="${o.favicon ?? "brand/radiology/favicon.svg"}"></head><body><img src="brand/radiology-lockup.svg"><img src="brand/radiology-lockup-inverse.svg"><img src="brand/radiology-lockup-ar.svg">${o.inline ? '<svg><polyline points="373,237 505,440 373,643"/></svg>' : ""}</body></html>`);
  return { webDir: web, brandDir: brand, product: "radiology" as const };
}

test("the official set passes", () => { assert.deepEqual(checkBrand(site()), []); });
test("an edited official file fails", () => { assert.match(checkBrand(site({ edit: true })).join("\n"), /radiology-lockup\.svg differs/); });
test("a home-made logo file fails", () => { assert.match(checkBrand(site({ extraLogo: true })).join("\n"), /logo\.svg: logos and icons come from brand\/ only/); });
test("an inline-drawn mark fails", () => { assert.match(checkBrand(site({ inline: true })).join("\n"), /drawn inline/); });
test("another product's or a non-brand favicon fails", () => { assert.match(checkBrand(site({ favicon: "favicon.svg" })).join("\n"), /favicon must be brand\/radiology/); assert.match(checkBrand({ ...site(), product: "dental" }).join("\n"), /favicon must be brand\/dental/); });
