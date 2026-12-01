// Architecture fitness functions (three-layer model, ADR-074). Layer 1 domain engines -> Layer 2 KVF -> (ports to) Layer 3 shared engines.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return f === "node_modules" ? [] : statSync(p).isDirectory() ? walk(p) : [p]; });
const sources = (pkg: string) => walk(join(ROOT, "packages", pkg, "src")).filter((f) => f.endsWith(".ts"));
/** Template literals (e.g. the scaffold generator emitting code for OTHER packages) are not imports of this file. */
const stripTemplates = (src: string) => src.replace(/`(?:\\.|[^`\\])*`/gs, "``");
const imports = (file: string): string[] => [...stripTemplates(readFileSync(file, "utf8")).matchAll(/(?:from|import)\s+["']([^"']+)["']/g)].map((m) => m[1] as string);

/** Adapters implement ports against external systems (HTTP). They are the only place network clients may live. */
const ADAPTERS = "adapters";
const PACKAGES = readdirSync(join(ROOT, "packages")).filter((p) => p !== ADAPTERS);
const LAYER2 = "vertical-framework";
const FORBIDDEN_RUNTIME = [/^@prisma\//, /^pg$/, /^@nestjs\//, /^express$/, /^axios$/, /^node:(http|https|net|dgram|child_process)$/, /^@aws-sdk\//];

test("KVF (layer 2) depends on no vertical and on nothing outside itself and node: builtins", () => {
  for (const f of sources(LAYER2)) for (const i of imports(f)) {
    const ok = i.startsWith("./") || i.startsWith("node:");
    assert.ok(ok, `${relative(ROOT, f)} imports ${i}`);
    assert.ok(!/radiology|reference/.test(i), `KVF imports a vertical: ${i}`);
  }
});

test("domain engines (layer 1) import only themselves, node builtins and KVF; never another vertical's package", () => {
  for (const pkg of PACKAGES.filter((p) => p !== LAYER2)) for (const f of sources(pkg)) for (const i of imports(f)) {
    const ok = i.startsWith("./") || i.startsWith("node:") || i === "@kiorly/vertical-framework" || (pkg === "provider-host" && i === "@kiorex/engines"); // the provider host is the one package that wraps the shared engine layer
    assert.ok(ok, `${relative(ROOT, f)} imports ${i}`);
  }
});

test("no I/O, database, web-framework or cloud-SDK imports in the pure packages (infrastructure stays behind ports and adapters)", () => {
  for (const pkg of PACKAGES) for (const f of sources(pkg)) for (const i of imports(f))
    for (const re of FORBIDDEN_RUNTIME) assert.ok(!re.test(i), `${relative(ROOT, f)} imports ${i}`);
});

test("no circular imports inside any package", () => {
  for (const pkg of PACKAGES) {
    const files = sources(pkg); const graph = new Map<string, string[]>();
    for (const f of files) graph.set(f, imports(f).filter((i) => i.startsWith("./")).map((i) => resolve(dirname(f), i)));
    const state = new Map<string, 1 | 2>();
    const visit = (n: string, trail: string[]) => {
      if (state.get(n) === 2) return;
      assert.notEqual(state.get(n), 1, `cycle in ${pkg}: ${[...trail, n].map((x) => relative(ROOT, x)).join(" -> ")}`);
      state.set(n, 1); for (const m of graph.get(n) ?? []) visit(m, [...trail, n]); state.set(n, 2);
    };
    for (const f of files) visit(f, []);
  }
});

test("every vertical package has a manifest and a test that runs the conformance suite", () => {
  for (const pkg of PACKAGES.filter((p) => p.endsWith("-domain"))) {
    assert.ok(readFileSync(join(ROOT, "packages", pkg, "src", "manifest.ts"), "utf8").includes("VerticalManifest"), `${pkg}: no manifest`);
    const tests = walk(join(ROOT, "packages", pkg, "test")).map((f) => readFileSync(f, "utf8")).join("\n");
    assert.ok(tests.includes("runConformance"), `${pkg}: conformance suite not run`);
  }
});

test("no tax-authority integration (ADR-011) and no clinical-AI enabling anywhere in source", () => {
  for (const pkg of PACKAGES) for (const f of sources(pkg)) {
    const s = readFileSync(f, "utf8");
    assert.ok(!/\b(ZATCA|e-?invoic(e|ing)\s+submi|ETA\s+portal)\b/i.test(s), `${relative(ROOT, f)} references a tax authority`);
    assert.ok(!/clinicalAiDefault:\s*"ENABLED"/.test(s), `${relative(ROOT, f)} enables clinical AI`);
  }
});

test("domain events are never raw PHI-bearing: event contracts list only id-like fields", () => {
  for (const [file, marker] of [["packages/radiology-domain/src/events.ts", "RADIOLOGY_EVENTS"], ["packages/dental-domain/src/events.ts", "DENTAL_EVENTS"]] as const) {
    const s = readFileSync(join(ROOT, file), "utf8");
    const block = s.slice(s.indexOf(marker), s.indexOf("as const"));
    for (const bad of ["patientName", "dob", "phone", "findings", "impression", "note", "probingDepth", "surfaces"]) assert.ok(!block.includes(`"${bad}"`), `${file}: event contract carries ${bad}`);
  }
});

test("adapters depend only on the domain ports, node builtins and global fetch; no vendor SDKs, no database, no other adapters packages", () => {
  for (const f of sources(ADAPTERS)) for (const i of imports(f)) {
    assert.ok(i.startsWith("./") || i.startsWith("node:") || i === "@kiorly/radiology-domain", `${relative(ROOT, f)} imports ${i}`);
    assert.ok(!/^(pg|@prisma\/|@aws-sdk\/|axios|express|@nestjs\/)/.test(i), `${relative(ROOT, f)} imports ${i}`);
  }
});
