// E02 parity: the live check (a permission list on the principal; each operation names the permissions that allow it) is NOT replaced. This test builds the equivalent
// policy-engine policies from the development role table and proves both give the same answer for every role x permission, that anything unknown is denied, that another
// tenant is always denied, and that the permission keys used in code and the manifest agree in both directions.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dentalManifest } from "@kiorly/dental-domain";
import { DEV_ROLES, MOBILE_MODULES } from "../src/mobile.ts";
import { decide } from "../src/policy.ts";
import type { Policy, Resource, Subject } from "../src/policy.ts";

const PERMS = dentalManifest.permissions.map((p) => p.key);
const policies: Policy[] = Object.entries(DEV_ROLES).map(([role, r]) => ({ id: `rbac:${role}`, effect: "ALLOW", roles: [role], actions: r.permissions, resourceTypes: ["*"], conditions: ["SAME_TENANT"] }));
const subject = (role: string, tenantId = "t1"): Subject => ({ id: `u-${role}`, tenantId, roles: [role], attrs: {} });
const res = (tenantId = "t1"): Resource => ({ type: "any", tenantId });
/** The live primitive in core.ts: an operation is allowed when the principal holds any of the listed permissions. */
const live = (perms: string[], need: string) => perms.includes(need);

test("every role x every manifest permission: the policy engine and the live check decide the same", () => {
  let n = 0;
  for (const [role, r] of Object.entries(DEV_ROLES)) for (const perm of PERMS) { assert.equal(decide(policies, subject(role), perm, res()).allowed, live(r.permissions, perm), `${role} ${perm}`); n++; }
  assert.ok(n >= 70);
});

test("default deny: unknown permission, unknown role and an empty policy set are denied; another tenant is always denied", () => {
  for (const role of Object.keys(DEV_ROLES)) {
    assert.equal(decide(policies, subject(role), "dental.made.up", res()).allowed, false);
    for (const perm of PERMS) assert.equal(decide(policies, subject(role, "t1"), perm, res("t2")).allowed, false, `${role} ${perm} cross-tenant`);
  }
  assert.equal(decide(policies, { id: "x", tenantId: "t1", roles: ["INTRUDER"], attrs: {} }, "dental.view", res()).allowed, false);
  assert.equal(decide([], subject("admin"), "dental.view", res()).allowed, false);
});

test("separation of duties holds in the role table: clinical signing stays clinical, configuration and money stay apart, legal review is its own role, no role has everything", () => {
  const has = (role: string, perm: string) => DEV_ROLES[role]!.permissions.includes(perm);
  for (const role of ["assistant", "admin", "frontdesk", "billing", "counsel"]) assert.equal(has(role, "dental.sign"), false, `${role} must not sign clinical records`);
  for (const role of ["dentist", "hygienist", "assistant", "frontdesk", "billing", "counsel"]) assert.equal(has(role, "dental.admin"), false, `${role} must not configure the clinic`);
  for (const role of Object.keys(DEV_ROLES)) if (role !== "counsel") assert.equal(has(role, "dental.consent.manage"), false, `${role} must not approve consent forms`);
  for (const perm of ["dental.audit.verify", "dental.patient_service"]) for (const role of Object.keys(DEV_ROLES)) assert.equal(has(role, perm), false, `${role} must not hold ${perm} by default`);
  for (const role of Object.keys(DEV_ROLES)) assert.ok(DEV_ROLES[role]!.permissions.length < PERMS.length);
});

test("every mobile module is gated by a permission that exists in the manifest", () => { for (const m of MOBILE_MODULES) assert.ok(PERMS.includes(m.permission), m.key); });

test("the permission keys used in the code and the manifest agree: nothing used is undeclared, nothing declared is unused", () => {
  const src = readdirSync(join(import.meta.dirname, "../src")).filter((f) => f.endsWith(".ts")).map((f) => readFileSync(join(import.meta.dirname, "../src", f), "utf8")).join("\n");
  const used = new Set([...src.matchAll(/"(dental\.[a-z_]+(?:\.[a-z_]+)*)"/g)].map((m) => m[1]!));
  const declared = new Set(PERMS);
  const notPermissions = new Set([...dentalManifest.featureFlags.map((f) => f.key), ...dentalManifest.entitlements.map((e) => e.key), ...MOBILE_MODULES.map((m) => m.key), ...dentalManifest.configSchemas.map((c) => c.key)]);
  assert.deepEqual([...used].filter((k) => !declared.has(k) && !notPermissions.has(k)), [], "a permission is checked in code but missing from the manifest");
  assert.deepEqual([...declared].filter((k) => !used.has(k)), [], "a permission is in the manifest but no code checks it");
});
