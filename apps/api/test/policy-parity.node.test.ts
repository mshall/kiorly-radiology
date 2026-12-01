// E02 parity: the live check (a permission list on the principal, requirePermission) is NOT replaced. This test builds the equivalent policy-engine policies from the
// development role table and proves both give the same answer for every role x permission, that anything unknown is denied, that another tenant is always denied,
// and that the permission keys used in code and the manifest agree in both directions.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { radiologyManifest } from "@kiorly/radiology-domain";
import { DEV_ROLES, MOBILE_MODULES } from "../src/mobile.ts";
import { requirePermission } from "../src/auth.ts";
import type { Principal } from "../src/auth.ts";
import { policy } from "@kiorex/engines";

const PERMS = radiologyManifest.permissions.map((p) => p.key);
const roleTable = Object.fromEntries(Object.entries(DEV_ROLES).map(([role, r]) => [role, new Set(r.permissions)]));
const principal = (role: string): Principal => ({ userId: `u-${role}`, orgId: "t1", role: "STAFF", permissions: DEV_ROLES[role]!.permissions, departmentIds: "*" });
const live = (p: Principal, perm: string) => { try { requirePermission(p, perm); return true; } catch { return false; } };

test("shared policy engine (@kiorex/engines policy.parityMismatches): the role table and the engine agree for every role x permission, unknown permissions are denied, another tenant is always denied", () => {
  assert.deepEqual(policy.parityMismatches(roleTable, PERMS), []);
  assert.ok(Object.keys(roleTable).length * PERMS.length >= 40);
});

test("the live check (requirePermission on the principal) grants exactly what the role table lists", () => {
  for (const role of Object.keys(DEV_ROLES)) for (const perm of PERMS) assert.equal(live(principal(role), perm), roleTable[role]!.has(perm), `${role} ${perm}`);
});

test("separation of duties holds in the role table: signing and release stay with the radiologist, money and configuration stay with the administrator, and no role has everything", () => {
  const has = (role: string, perm: string) => DEV_ROLES[role]!.permissions.includes(perm);
  for (const role of ["reception", "technician", "admin"]) { assert.equal(has(role, "radiology.sign"), false, role); assert.equal(has(role, "radiology.release"), false, role); }
  for (const role of ["reception", "technician", "radiologist"]) { assert.equal(has(role, "radiology.finance.view"), false, role); assert.equal(has(role, "radiology.admin"), false, role); }
  for (const perm of ["radiology.audit.verify", "radiology.gateway", "radiology.referral.issue"]) for (const role of Object.keys(DEV_ROLES)) assert.equal(has(role, perm), false, `${role} must not hold ${perm} by default`);
  for (const role of Object.keys(DEV_ROLES)) assert.ok(DEV_ROLES[role]!.permissions.length < PERMS.length);
});

test("department scope: a permission is limited to the user's departments (the engine has no department condition, so this stays a live-only rule and is pinned here)", () => {
  const p: Principal = { ...principal("reception"), departmentIds: ["d1"] };
  assert.doesNotThrow(() => requirePermission(p, "radiology.register", "d1"));
  assert.throws(() => requirePermission(p, "radiology.register", "d2"), (e: any) => e.code === "DEPARTMENT_FORBIDDEN");
  assert.throws(() => requirePermission(p, "radiology.admin", "d1"), (e: any) => e.code === "FORBIDDEN");
});

test("the permission keys used in the code and the manifest agree: nothing used is undeclared, nothing declared is unused", () => {
  const src = readdirSync(join(import.meta.dirname, "../src")).filter((f) => f.endsWith(".ts")).map((f) => readFileSync(join(import.meta.dirname, "../src", f), "utf8")).join("\n");
  const used = new Set([...src.matchAll(/"(radiology\.[a-z]+(?:\.[a-z]+)*)"/g)].map((m) => m[1]!));
  const declared = new Set(PERMS);
  const flagsAndEntitlements = new Set([...radiologyManifest.featureFlags.map((f) => f.key), ...radiologyManifest.entitlements.map((e) => e.key), ...radiologyManifest.configSchemas.map((c) => c.key), ...MOBILE_MODULES.map((m) => m.key)]);
  const undeclared = [...used].filter((k) => !declared.has(k) && !flagsAndEntitlements.has(k) && !/^radiology\.(enabled|ai|teleradiology|portable_home|enterprise_imaging|pacs|drive_sync)/.test(k));
  assert.deepEqual(undeclared, [], "a permission is checked in code but missing from the manifest");
  const unused = [...declared].filter((k) => !used.has(k));
  assert.deepEqual(unused, [], "a permission is in the manifest but no code checks it");
});
