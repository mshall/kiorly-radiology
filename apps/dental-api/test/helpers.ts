import pg from "pg";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import assert from "node:assert/strict";
import type { ImagingPort } from "@kiorly/dental-domain";
import { Db } from "../src/db.ts";
import { TokenService } from "../src/auth.ts";
import type { Principal } from "../src/auth.ts";
import { buildApp } from "../src/app.ts";
import type { App } from "../src/app.ts";
import { buildServer } from "../src/http.ts";
process.env.KX_CONTRACT_STRICT ??= "1"; // every emitted event is validated against @kiorex/contracts in the tests (src/outbox.ts)

const ADMIN_URL = process.env.KD_TEST_ADMIN_URL ?? "postgres://postgres:postgres@localhost:5433/postgres";
export const T0 = "2027-02-10T08:00:00.000Z";

export interface FakeImaging extends ImagingPort { down: boolean; calls: { idempotencyKey: string; referralId: string; modalityCode: string; bodyPart: string }[] }
export interface Resp { status: number; body: any }
export interface World {
  db: Db; app: App; tokens: TokenService; server: Server; base: string; dbName: string; imaging: FakeImaging; clock: { t: number }; reach: { up: boolean };
  call(who: Principal | string | undefined, method: string, path: string, body?: unknown, o?: { key?: string; noKey?: boolean }): Promise<Resp>;
  close(): Promise<void>;
}

/** Fresh database per test file (`kiorly_dental_test_<pid>_<rand>`): created, migrated from the real migration files, dropped on close. Never touches another database. */
export async function createWorld(extra: Partial<import("../src/core.ts").Deps> = {}, serverOpts?: (db: Db, tokens: TokenService) => import("../src/http.ts").ServerOptions): Promise<World> {
  const admin = new pg.Client({ connectionString: ADMIN_URL }); await admin.connect();
  const dbName = `kiorly_dental_test_${process.pid}_${Math.floor(Math.random() * 1e6)}`;
  await admin.query(`create database ${dbName}`); await admin.end();
  const db = new Db(ADMIN_URL.replace(/\/[^/]*$/, `/${dbName}`));
  await db.migrate();
  const clock = { t: Date.parse(T0) }; const reach = { up: true };
  const imaging: FakeImaging = { down: false, calls: [], async requestReferral(i) { if (imaging.down) throw new Error("radiology engine unreachable"); imaging.calls.push(i); return { referralRef: `ref-${i.referralId}` }; } };
  const tokens = new TokenService("t".repeat(40));
  const app = buildApp({ db, tokens, imaging, now: () => new Date(clock.t).toISOString(), kiorexReachable: () => reach.up, auditSealMarginMs: 0, ...extra });
  const server = buildServer(app, tokens, serverOpts?.(db, tokens) ?? {});
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call: World["call"] = async (who, method, path, body, o = {}) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (who) headers.authorization = `Bearer ${typeof who === "string" ? who : tokens.sign(who, 600)}`;
    if (method !== "GET" && !o.noKey) headers["idempotency-key"] = o.key ?? randomUUID();
    const res = await fetch(base + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: await res.json() };
  };
  return { db, app, tokens, server, base, dbName, imaging, clock, reach, call, async close() {
    await new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); }); await db.close();
    const a = new pg.Client({ connectionString: ADMIN_URL }); await a.connect(); await a.query(`drop database if exists ${dbName} with (force)`); await a.end();
  } };
}

const P = (orgId: string, userId: string, permissions: string[], o: Partial<Principal> = {}): Principal => ({ userId, orgId, role: "STAFF", permissions, ...o });
export const who = {
  dentist: (org: string, o: Partial<Principal> = {}) => P(org, "dr-1", ["dental.view", "dental.chart", "dental.sign", "dental.plan", "dental.treat", "dental.imaging.request", "dental.billing.view"], { credentialStatus: "VERIFIED", ...o }),
  hygienist: (org: string) => P(org, "hyg-1", ["dental.view", "dental.chart"], { credentialStatus: "VERIFIED" }),
  assistant: (org: string) => P(org, "asst-1", ["dental.view", "dental.assist", "dental.sterilization.manage", "dental.lab.manage"]),
  admin: (org: string) => P(org, "admin-1", ["dental.view", "dental.admin", "dental.billing.view"]),
  viewer: (org: string) => P(org, "viewer-1", ["dental.view"]),
  kiorly: (org: string) => P(org, "kiorly-admin", [], { role: "KIORLY_ADMIN" }),
};

export const STER_POLICY = { approvedBy: "officer-1", programs: { P134: { minTemperatureC: 134, minHoldMinutes: 4 } }, requireChemicalIndicator: true, requireBiPassBeforeRelease: false, packShelfLifeDays: 30 };
export const ALL_FLAGS = ["dental.enabled", "dental.imaging", "dental.lab_work_orders", "dental.marketplace"];
export const ALL_ENTITLEMENTS = ["dental.access", "dental.specialties", "dental.lab_work_orders", "dental.imaging", "dental.marketplace"];
export interface Site { orgId: string; patient: string; minor: string; chair: string }
export const ok = (r: Resp, status = 200): any => { assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };

/** Builds a complete tenant through the real HTTP API. */
export async function buildSite(w: World, o: { structure?: "INDEPENDENT_ORGANIZATION" | "INTEGRATED_DEPARTMENT"; kiorex?: "CONNECTED" | "DISCONNECTED"; hostVerticals?: string[]; flags?: string[]; entitlements?: string[]; policy?: object | null; label?: string } = {}): Promise<Site> {
  const orgId = `${o.label ?? "org"}_${randomUUID().slice(0, 8)}`; const K = who.kiorly(orgId), adm = who.admin(orgId);
  const structure = o.structure ?? "INDEPENDENT_ORGANIZATION"; const kiorex = o.kiorex ?? "DISCONNECTED";
  ok(await w.call(K, "POST", "/v1/admin/organizations", { id: orgId, name: orgId, structure, kiorex, hostVerticals: o.hostVerticals ?? (structure === "INTEGRATED_DEPARTMENT" ? ["clinic"] : []) }));
  ok(await w.call(K, "PUT", `/v1/admin/organizations/${orgId}/entitlements`, { keys: o.entitlements ?? ALL_ENTITLEMENTS }));
  const flags = o.flags ?? ALL_FLAGS;
  if (flags.length) ok(await w.call(K, "PUT", `/v1/admin/organizations/${orgId}/flags`, { flags: Object.fromEntries(flags.map((f) => [f, true])), gateEvidence: Object.fromEntries(flags.map((f) => [f, "TEST-GATE"])) }));
  const policy = o.policy === undefined ? STER_POLICY : o.policy;
  ok(await w.call(adm, "PUT", "/v1/config/dental/ORGANIZATION", { value: { chairTurnoverMinutes: 15, ...(policy ? { sterilization: policy } : {}) }, reason: "test setup" }));
  if (kiorex === "CONNECTED") ok(await w.call(adm, "PUT", "/v1/marketplace/switch", { enabled: true }));
  const dr = who.dentist(orgId);
  ok(await w.call(dr, "POST", "/v1/patients", { patientRef: "pt1", dob: "1990-01-01" }));
  ok(await w.call(dr, "POST", "/v1/patients", { patientRef: "kid1", dob: "2018-01-01" }));
  ok(await w.call(adm, "POST", "/v1/chairs", { chairId: "chair1", branchId: "b1", label: "Chair 1" }));
  return { orgId, patient: "pt1", minor: "kid1", chair: "chair1" };
}

export async function outbox(w: World, orgId: string): Promise<{ idempotency_key: string; event: any; status: string; last_error: string | null }[]> {
  return w.db.system(async (c) => (await c.query("select idempotency_key, event, status, last_error from outbox where org_id=$1 order by id", [orgId])).rows);
}
export const iso = (hh: string, mm = "00", day = "2027-02-11") => new Date(`${day}T${hh}:${mm}:00.000Z`).toISOString();

/** Seeds the starter forms, has "counsel" approve the general form once per organisation, and records a signed consent under the given id (guardian-signed for a minor). */
export async function giveConsent(w: World, orgId: string, patientRef: string, id: string, o: { guardian?: boolean; planId?: string; itemId?: string } = {}): Promise<string> {
  const counsel = P(orgId, "counsel-1", ["dental.view", "dental.consent.manage"]);
  await w.call(counsel, "POST", "/v1/consent-templates/seed", {});
  const t = ok(await w.call(counsel, "GET", "/v1/consent-templates")).templates.find((x: any) => x.template.kind === "GENERAL_TREATMENT");
  if (t.template.status === "DRAFT") ok(await w.call(counsel, "POST", `/v1/consent-templates/${t.id}/approve`, { legalReviewRef: "TEST-LEGAL-REVIEW" }));
  ok(await w.call(who.dentist(orgId), "POST", "/v1/consents", { consentId: id, patientRef, templateId: t.id, by: o.guardian ? "GUARDIAN" : "PATIENT", signerName: "Test Signer", ...(o.guardian ? { guardianRef: "guardian-9" } : {}), method: "TYPED", signature: "Test Signer", locale: "en", ...(o.planId ? { planId: o.planId } : {}), ...(o.itemId ? { itemId: o.itemId } : {}) }));
  return id;
}
