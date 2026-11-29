// Usage: node packages/vertical-framework/scripts/scaffold.ts <id> "<English name>" "<Arabic name>" cap1,cap2 [outDir]
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { renderVerticalScaffold } from "../src/scaffold.ts";
import { isCapabilityId } from "../src/capabilities.ts";

const [id, nameEn, nameAr, caps, out = "."] = process.argv.slice(2);
if (!id || !nameEn || !nameAr || !caps) { console.error("usage: scaffold <id> <nameEn> <nameAr> <cap,cap> [outDir]"); process.exit(2); }
const capabilities = caps.split(",");
const bad = capabilities.filter((c) => !isCapabilityId(c));
if (bad.length) { console.error(`unknown capabilities: ${bad.join(", ")}`); process.exit(2); }
const files = renderVerticalScaffold({ id, nameEn, nameAr, capabilities });
for (const [p, content] of Object.entries(files)) {
  const target = join(out, p);
  if (existsSync(target)) { console.error(`refusing to overwrite ${target}`); process.exit(1); }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  console.log(`wrote ${target}`);
}
