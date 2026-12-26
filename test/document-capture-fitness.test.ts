/**
 * Architecture fitness (W359 / DC-11, adopted by W583-D2): no NEW document camera, scanner, picker or canvas image encoder
 * outside the shared Document Capture SDK (@kiorly/document-capture). The engine is the canonical Clinic file
 * `scripts/ci/document-capture-fitness.mjs`, copied byte for byte and pinned by SHA-256 below, so drift is a red test,
 * not a silent fork. Rule, allowlist and adoption/update procedure: Clinic `_docs/document-capture/FITNESS_RULE.md`.
 * Runs from the existing root architecture suite `npm run test:arch` (part of `npm test`; no new required-check name).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

const ROOT = resolve(import.meta.dirname, "..");
const script = join(ROOT, "scripts", "ci", "document-capture-fitness.mjs");
const configFile = join(ROOT, "scripts", "ci", "document-capture-fitness.config.json");
const allowlistFile = join(ROOT, "scripts", "ci", "document-capture-allowlist.json");
/** SHA-256 of Clinic origin/main `scripts/ci/document-capture-fitness.mjs` (canonical copy c443becf...9ac7b). */
const ENGINE_SHA256 = "c443becfe6945a8c6856a31e36d4facc88fe32a838a1a5a03cdf0b5a0989ac7b";
const TODAY = "2026-12-26";

type Entry = { id: string; file: string; signals: Record<string, number>; class: string; owner: string; expiry: string | null; expiryRef: string };
const run = (args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

describe("document capture fitness rule", () => {
  it("vendored engine is identical to the canonical Clinic copy (pinned SHA-256)", () => {
    assert.equal(createHash("sha256").update(readFileSync(script)).digest("hex"), ENGINE_SHA256);
  });

  it("the real tree has no unauthorised capture implementation, stale or expired allowlist entry", () => {
    const r = run(["--repo", ROOT]);
    assert.equal(r.stderr, "");
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /document-capture-fitness: \d+ files scanned, \d+ allowlist entries/);
    assert.ok(r.stdout.includes("document-capture-fitness: ok"));
  });

  it("allowlist rows carry an owner and a reason, with exact files and no wildcards", () => {
    const a = JSON.parse(readFileSync(allowlistFile, "utf8")) as { entries: Entry[] };
    assert.ok(a.entries.length > 0);
    for (const e of a.entries) {
      assert.equal(typeof e.owner, "string");
      assert.ok(e.owner.length > 0);
      assert.ok(typeof e.expiryRef === "string" && e.expiryRef.length > 0);
      assert.doesNotMatch(String(e.file), /[*?{}[\]]/);
      if (e.class === "MIGRATE_TO_SDK") assert.match(String(e.expiry), /^\d{4}-\d{2}-\d{2}$/);
    }
  });

  describe("mutation proofs on a scratch tree (real config and real allowlist)", () => {
    let dir = "";
    const real = JSON.parse(readFileSync(allowlistFile, "utf8")) as { entries: Entry[] };
    const config = JSON.parse(readFileSync(configFile, "utf8")) as { roots: string[] };
    const go = () => run(["--repo", dir, "--today", TODAY]);
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "dcfit-rad-"));
      for (const r of config.roots) mkdirSync(join(dir, r), { recursive: true });
      for (const e of real.entries) {
        mkdirSync(join(dir, dirname(e.file)), { recursive: true });
        cpSync(join(ROOT, e.file), join(dir, e.file));
      }
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it("scratch copy of the scanned files with the real allowlist passes", () => {
      const r = go();
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.ok(r.stdout.includes("document-capture-fitness: ok"));
    });

    it('fails on a type="file" input added in a new file with the documented message', () => {
      const rel = "apps/web/public/new-capture.js";
      writeFileSync(join(dir, rel), 'const input = document.createElement("input"); input.type = "file"; input.accept = "application/pdf";\n');
      const r = go();
      assert.equal(r.status, 1);
      assert.match(r.stderr, /NEW unauthorised document capture implementation: apps\/web\/public\/new-capture\.js \(FILE_INPUT x1, line 1\)/);
    });

    it("fails when the counted site is deleted without lowering its allowlist row", () => {
      const rel = "apps/web/public/ris-ui.js";
      const before = readFileSync(join(dir, rel), "utf8");
      const after = before.replace('inp.type = "file";', "");
      assert.notEqual(after, before, "the counted assignment must exist for this proof");
      writeFileSync(join(dir, rel), after);
      const r = go();
      assert.equal(r.status, 1);
      assert.match(r.stderr, /stale allowlist entry RD-01: apps\/web\/public\/ris-ui\.js has no capture sites any more, delete the entry \(ratchet\)/);
    });

    it("fails when a new capture site is added to an allowlisted file", () => {
      const rel = "apps/web/public/ris-ui.js";
      writeFileSync(join(dir, rel), `${readFileSync(join(dir, rel), "utf8")}\nconst extra = '<input type="file" accept="application/pdf" />';\n`);
      const r = go();
      assert.equal(r.status, 1);
      assert.match(r.stderr, /NEW capture site in allowlisted file apps\/web\/public\/ris-ui\.js: FILE_INPUT 2 found, 1 allowed \(entry RD-01, line 259,\d+\)\./);
    });
  });
});
