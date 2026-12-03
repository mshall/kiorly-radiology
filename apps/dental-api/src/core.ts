import { createHash } from "node:crypto";
import { dentalManifest, resolveDentalConfig } from "@kiorly/dental-domain";
import type { DentalConfig, ImagingPort, PrescriptionPort } from "@kiorly/dental-domain";
import { DomainError, canonicalJson, resolveOperatingMode } from "@kiorly/vertical-framework";
import type { ResolvedMode } from "@kiorly/vertical-framework";
import { audit } from "./db.ts";
import type { Db, Tx } from "./db.ts";
import type { Principal, TokenService } from "./auth.ts";
import { flagGate } from "@kiorex/engines";

/** Messaging port (NotificationPort). Simulated in development; a real provider needs the provider go-live and the dental.messaging flag. */
export interface Notifier { mode: "simulated" | "real"; send(i: { idempotencyKey: string; patientRef: string; channel: string; locale: "en" | "ar"; templateKey: string; text: string }): Promise<{ providerRef: string }> }
export interface Deps { /** KD_MODE=production: no simulated adapter or provider fixture may run. */ productionMode?: boolean; /** WS5 Kiorly Pay: signed product client, callback secrets (current, previous), verifier (@kiorex/contracts verifyWebhook). */ payClient?: import("@kiorly/vertical-framework").PayClientPort | null; payCallbackSecrets?: string[]; payVerify?: import("@kiorly/vertical-framework").CallbackVerifier; /** ADR-101 hub callback secrets (current, previous). */ commsCallbackSecrets?: string[]; db: Db; tokens: TokenService; imaging: ImagingPort; now: () => string; kiorexReachable: () => boolean; notifier?: Notifier; prescriptions?: PrescriptionPort; /** E48: seal only audit rows older than this (default 5 minutes); tests set 0. */ auditSealMarginMs?: number; /** Provider layer (E47 E34): environment, injected transports (tests use recorded exchanges) and the secret source for "env:NAME" references. */ providerEnvironment?: "dev" | "test" | "staging" | "prod"; providerHttp?: import("@kiorex/engines").providers.HttpTransport; providerStream?: import("@kiorex/engines").providers.StreamTransport; providerSecrets?: Record<string, string | undefined> }
export type Rec = Record<string, any>;

/** A domain error that carries extra machine-readable fields (for example the flag key of FEATURE_DISABLED). */
export class GateError extends DomainError {
  readonly details: Record<string, unknown>;
  constructor(code: string, message: string, details: Record<string, unknown>) { super(code, message); this.details = details; }
}

export interface Ctx { c: Tx; p: Principal; orgId: string; now: string; key: string; org: Rec; flags: Set<string>; ents: Set<string>; mode: ResolvedMode; cfg(): Promise<DentalConfig> }
export interface OpSpec<I> {
  name: string;
  /** Any of these permission keys; "@KIORLY_ADMIN" means the platform-admin role; "@PATIENT" means a patient token that names its patient (patientRef). */
  perm: string[];
  write?: boolean;
  /** Sub-feature flag that gates only this operation's writes (the master flag `dental.enabled` gates every write). */
  flag?: string;
  /** Entitlement (plan add-on) required for this operation; without it the operation answers 403 FEATURE_DISABLED. */
  entitlement?: string;
  /** Record a read of sensitive data in the audit chain (ids only). */
  audit?: boolean;
  /** Admin plane (flags, entitlements, configuration): not blocked by the vertical being off, otherwise it could never be switched on. */
  admin?: boolean;
  entity?: string;
  org?: (i: I) => string;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const bad = (m: string) => new DomainError("BAD_REQUEST", m);
export const notFound = (what: string) => new DomainError("NOT_FOUND", what);
export function ident(v: unknown, n: string): string { if (typeof v === "string" && /^[A-Za-z0-9_.:~-]{1,80}$/.test(v)) return v; throw bad(`${n} must be 1 to 80 characters of letters, digits and _ . : ~ -`); }
export function str(v: unknown, n: string, max = 500): string { if (typeof v === "string" && v.trim() && v.length <= max) return v; throw bad(`${n} is required (text up to ${max} characters)`); }
export function num(v: unknown, n: string): number { if (typeof v === "number" && Number.isFinite(v)) return v; throw bad(`${n} must be a number`); }
export function arr<T = unknown>(v: unknown, n: string): T[] { if (Array.isArray(v)) return v as T[]; throw bad(`${n} must be a list`); }
export function oneOf<T extends string>(v: unknown, n: string, allowed: readonly T[]): T { if (typeof v === "string" && (allowed as readonly string[]).includes(v)) return v as T; throw bad(`${n} must be one of ${allowed.join(", ")}`); }
export function obj(v: unknown, n: string): Rec { if (v && typeof v === "object" && !Array.isArray(v)) return v as Rec; throw bad(`${n} must be an object`); }
export const isoDate = (v: unknown, n: string): string => { const s = str(v, n, 40); if (Number.isNaN(Date.parse(s))) throw bad(`${n} must be a date-time`); return s; };

export type Table = "exams" | "perio_charts" | "plans" | "work_orders" | "sterilizer_cycles" | "instrument_packs" | "chairs" | "equipment" | "imaging_requests" | "patients" | "appointments" | "notes" | "consent_templates" | "consents" | "prescriptions" | "invoices" | "claims" | "recalls" | "specialty_records";
export async function row(c: Tx, t: Table, orgId: string, id: string, lock = false): Promise<Rec> {
  const r = await c.query(`select * from ${t} where org_id=$1 and ${t === "patients" ? "patient_ref" : "id"}=$2${lock ? " for update" : ""}`, [orgId, id]);
  if (!r.rowCount) throw notFound(`${t} ${id}`);
  return r.rows[0] as Rec;
}
export function checkRev(r: Rec, expected: unknown): void {
  if (expected !== undefined && expected !== r.rv) throw new DomainError("VERSION_CONFLICT", `expected revision ${String(expected)}, record is at ${String(r.rv)}`);
}
export async function loadConfig(c: Tx, orgId: string): Promise<DentalConfig> {
  const r = await c.query("select distinct on (layer) layer, value from config where org_id=$1 and key='dental' order by layer, version desc", [orgId]);
  const by: Rec = Object.fromEntries(r.rows.map((x) => [x.layer, x.value]));
  return resolveDentalConfig(by.MARKET, by.ORGANIZATION);
}
/** Gap-free per-organisation counter (invoice numbers). Locked by the row, so two concurrent invoices never share a number. */
export async function nextCounter(c: Tx, orgId: string, name: string): Promise<number> {
  const r = await c.query("insert into org_counters(org_id,name,value) values($1,$2,1) on conflict (org_id,name) do update set value=org_counters.value+1 returning value", [orgId, name]);
  return r.rows[0].value as number;
}
export async function patientDob(c: Tx, orgId: string, ref: string): Promise<string> {
  const r = await row(c, "patients", orgId, ref).catch(() => { throw notFound(`patient ${ref}`); });
  return (r.dob as Date).toISOString().slice(0, 10);
}

/**
 * E06 on the shared engine (G-P1-04): the organisation's flag rows become a flag snapshot evaluated by @kiorex/engines `flagGate`, so Dental follows the same rules
 * as every product: a row turns a flag on or off; with no row it follows the manifest default (only ordinary capabilities default on); a launch-locked flag is on
 * only with gate evidence recorded; a flag whose dependency is off is off. A key the manifest does not declare keeps the row's value.
 */
export function effectiveFlags(rows: { key: string; enabled: boolean; gate_evidence?: string | null }[]): Set<string> {
  const defs = dentalManifest.featureFlags.map((f) => ({ key: f.key, dependsOn: ((f as { dependsOn?: string[] }).dependsOn ?? []) as readonly string[], launchLocked: !!f.launchLocked }));
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const snapshot: flagGate.FlagSnapshot = { product: "kiorly-dental", version: 1, generatedAt: "1970-01-01T00:00:00.000Z", flags: dentalManifest.featureFlags.map((f) => {
    const r = byKey.get(f.key); const on = r ? r.enabled : !!f.defaultOn;
    return { key: f.key, launchLocked: !!f.launchLocked, gateSatisfied: !f.launchLocked || !!r?.gate_evidence, values: { orgs: { org: on ? "ON" : "OFF" } } };
  }) };
  const on = new Set<string>(defs.filter((d) => flagGate.isEnabled(snapshot, defs, d.key, { orgId: "org" })).map((d) => d.key));
  for (const r of rows) if (!defs.some((d) => d.key === r.key) && r.enabled) on.add(r.key);
  return on;
}
export const KNOWN_FLAGS = dentalManifest.featureFlags.map((f) => f.key);
export const KNOWN_ENTITLEMENTS = dentalManifest.entitlements.map((e) => e.key);
const PERMS = new Set(dentalManifest.permissions.map((p) => p.key));

/**
 * One operation = one transaction. Gates, in order: tenant (RLS) context, vertical availability (writes only: OFF never hides data),
 * sub-feature flag (that operation's writes only), permission, then idempotency replay, the handler, command record and audit.
 * Authentication happens before this, in the HTTP layer. Safety controls (sterilization release, disinfection, consent, guardian,
 * pregnancy) are inside the domain functions and have no flag: nothing here can switch them.
 */
export function makeOp(d: Deps) {
  return function op<I, R>(spec: OpSpec<I>, fn: (x: Ctx, i: I) => Promise<R>): (p: Principal, i: I, key?: string) => Promise<R> {
    for (const q of spec.perm) if (q !== "@KIORLY_ADMIN" && q !== "@PATIENT" && !PERMS.has(q)) throw new Error(`operation ${spec.name} uses a permission outside the manifest: ${q}`);
    return async (p, i, key = "") => {
      const orgId = spec.org ? spec.org(i) : p.orgId;
      if (orgId !== p.orgId && p.role !== "KIORLY_ADMIN") throw new DomainError("FORBIDDEN", "another organisation");
      return d.db.tenant(orgId, async (c) => {
        if (spec.write) {
          if (!key) throw new DomainError("IDEMPOTENCY_KEY_REQUIRED", "writes need an Idempotency-Key");
          await c.query("select pg_advisory_xact_lock(hashtext($1))", [`cmd:${orgId}:${key}`]);
        }
        const o = (await c.query("select * from organizations where id=$1", [orgId])).rows[0] as Rec | undefined;
        if (!o) throw notFound("organization");
        const flags = effectiveFlags((await c.query("select key, enabled, gate_evidence from flag_state where org_id=$1", [orgId])).rows);
        const ents = (await c.query("select key from entitlements where org_id=$1 and granted", [orgId])).rows.map((r) => r.key as string);
        const entSet = new Set<string>(ents);
        const sw = !!o.marketplace_enabled;
        const mode = resolveOperatingMode(dentalManifest, {
          structure: o.structure, kiorex: o.kiorex, country: o.country, grantedEntitlements: ents, enabledFlags: [...flags],
          hostOrganizationVerticals: o.host_verticals, marketplaceSwitches: { organization: sw, branch: sw, department: sw, service: sw }, kiorexReachable: d.kiorexReachable(),
        });
        if (spec.write && !spec.admin) {
          if (!mode.verticalAvailable) throw new GateError("FEATURE_DISABLED", "Kiorly Dental is not available for this organisation", { key: "dental.enabled", scope: "org", reasons: mode.unavailableReasons });
          if (spec.entitlement && !entSet.has(spec.entitlement)) throw new GateError("FEATURE_DISABLED", `${spec.entitlement} is not part of this organisation's plan`, { key: spec.entitlement, scope: "entitlement" });
          if (spec.flag && !flags.has(spec.flag)) throw new GateError("FEATURE_DISABLED", `${spec.flag} is off for this organisation`, { key: spec.flag, scope: "org" });
        }
        if (!spec.perm.some((q) => (q === "@KIORLY_ADMIN" ? p.role === "KIORLY_ADMIN" : q === "@PATIENT" ? p.role === "PATIENT" && typeof p.patientRef === "string" && p.patientRef.length > 0 : p.role !== "PATIENT" && p.permissions.includes(q)))) throw new DomainError("FORBIDDEN", `missing ${spec.perm.join(" or ")}`);
        const hash = sha(spec.name + canonicalJson(i ?? null));
        if (spec.write) {
          const prev = await c.query("select req_hash, result from commands where org_id=$1 and key=$2", [orgId, key]);
          if (prev.rowCount) {
            if (prev.rows[0].req_hash !== hash) throw new DomainError("IDEMPOTENCY_KEY_REUSED", "this Idempotency-Key was used for a different request");
            return prev.rows[0].result as R;
          }
        }
        let cfg: Promise<DentalConfig> | undefined;
        const x: Ctx = { c, p, orgId, now: d.now(), key, org: o, flags, ents: entSet, mode, cfg: () => (cfg ??= loadConfig(c, orgId)) };
        const r = await fn(x, i);
        if (!spec.write && spec.audit) await audit(c, orgId, p.userId, `read:${spec.name}`, spec.entity ?? spec.name, String((i as Rec | undefined)?.patientRef ?? (i as Rec | undefined)?.id ?? "-"), {});
        if (spec.write) {
          await c.query("insert into commands(org_id,key,req_hash,result) values($1,$2,$3,$4)", [orgId, key, hash, JSON.stringify(r ?? null)]);
          await audit(c, orgId, p.userId, spec.name, spec.entity ?? spec.name, String((r as Rec | undefined)?.id ?? "-"), { key });
        }
        return r;
      });
    };
  };
}
export type Op = ReturnType<typeof makeOp>;
