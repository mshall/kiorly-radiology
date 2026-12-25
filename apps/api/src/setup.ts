import { assessRegistration, type RegistrationInput } from "./registration.ts";
import { checkPrepConfig } from "./prep.ts";
import { parseCostInputs } from "./cost-inputs.ts";
import { parseThresholds } from "./fi-settings.ts";
import { effectiveFlags } from "./pacs-integration.ts";
import { checkProtocolConfig } from "./protocols.ts";
import { checkReferenceLevels } from "./dose.ts";
import { checkLedgerVat } from "./accountant-export.ts";
import { checkCodeMap } from "./terminology.ts";
import { createHash, randomUUID } from "node:crypto";
import { checkFollowupRules, checkContrastPolicy, DomainError, radiologyManifest, parseQuota, parseCostRates } from "@kiorly/radiology-domain";
import { resolveOperatingMode, marketplaceDecision } from "@kiorly/vertical-framework";
import type { OperatingContext, OrganizationType, KiorlyConnectivity } from "@kiorly/vertical-framework";
import { audit } from "./db.ts";
import type { Tx } from "./db.ts";
import { requirePermission, requireRole } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { DEFAULT_ONBOARDING_POLICIES, assessCompleteness, type PatientRecord } from "@kiorly/patient-identity";
import { canonicalPhoneDigits, identityApi, nidHashFor, validateNationalIdOrThrow } from "./patient-identity.ts";
import type { Deps } from "./deps.ts";
import { isKuxfKillSwitch } from "./kuxf-flags.ts";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const CONFIG_KEYS = ["entitlements", "flags", "release_policy", "retention", "walk_in_modalities", "screening_rules", "comms_hub", "kiorly_pay", "credential_rules", "contrast_safety", "structured_followup", "booking_deposit", "capacity", "tat_targets", "dsr_policy", "retention_rules", "inventory_kits", "prep_instructions", "protocols", "dose_reference_levels", "ledger_vat", "procedure_code_map", "fi_thresholds", "cost_inputs", "imaging_storage_quota", "imaging_cost_rates", "staff_reading_modalities", "staff_on_leave"] as const;
type ConfigKey = (typeof CONFIG_KEYS)[number];

export async function getConfig<T>(c: Tx, orgId: string, key: ConfigKey, fallback: T): Promise<T> {
  const r = await c.query("select value from config_versions where org_id=$1 and key=$2 order by version desc limit 1", [orgId, key]);
  return r.rowCount ? (r.rows[0].value as T) : fallback;
}

export function setupApi(d: Deps) {
  const { db } = d;
  const ident = identityApi(d);

  /** Kiorly staff provisioning of a tenant. Entitlements start empty: nothing is on until explicitly granted. */
  async function provisionOrganization(p: Principal, i: { id: string; name: string; orgCode: string; structure: OrganizationType; kiorly: KiorlyConnectivity; hostVerticals?: string[]; country?: string }) {
    requireRole(p, "KIORLY_ADMIN");
    return db.system(async (c) => {
      await c.query("insert into organizations(id,name,org_code,structure,kiorly,host_verticals,country) values($1,$2,$3,$4,$5,$6,$7)", [i.id, i.name, i.orgCode, i.structure, i.kiorly, i.hostVerticals ?? [], i.country ?? "EG"]);
      await audit(c, i.id, p.userId, "ORG_PROVISIONED", "organization", i.id, { structure: i.structure, kiorly: i.kiorly });
      return { id: i.id };
    });
  }

  async function addBranch(p: Principal, i: { id: string; name: string }) {
    requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => { await c.query("insert into branches(id,org_id,name) values($1,$2,$3)", [i.id, p.orgId, i.name]); await audit(c, p.orgId, p.userId, "BRANCH_ADDED", "branch", i.id); return i; });
  }
  async function addDepartment(p: Principal, i: { id: string; branchId: string; type: string; name: string }) {
    requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => {
      if (!radiologyManifest.departmentTypes.includes(i.type)) throw new DomainError("UNSUPPORTED_DEPARTMENT_TYPE", i.type);
      const b = await c.query("select 1 from branches where id=$1", [i.branchId]); if (!b.rowCount) throw new DomainError("NOT_FOUND", "branch");
      await c.query("insert into departments(id,org_id,branch_id,type,name) values($1,$2,$3,$4,$5)", [i.id, p.orgId, i.branchId, i.type, i.name]);
      await audit(c, p.orgId, p.userId, "DEPARTMENT_ADDED", "department", i.id); return i;
    });
  }
  async function addService(p: Principal, i: { id: string; departmentId: string; modality: string; code: string; nameEn: string; nameAr?: string; priceMinor: number }) {
    requirePermission(p, "radiology.admin", i.departmentId);
    return db.tenant(p.orgId, async (c) => {
      const dep = await c.query("select 1 from departments where id=$1", [i.departmentId]); if (!dep.rowCount) throw new DomainError("NOT_FOUND", "department");
      await c.query("insert into services(id,org_id,department_id,modality,code,name_en,name_ar,price_minor) values($1,$2,$3,$4,$5,$6,$7,$8)", [i.id, p.orgId, i.departmentId, i.modality, i.code, i.nameEn, i.nameAr ?? "", i.priceMinor]);
      await audit(c, p.orgId, p.userId, "SERVICE_ADDED", "service", i.id); return i;
    });
  }
  async function addEquipment(p: Principal, i: { id: string; branchId: string; name: string; modalities: string[]; requiredQualification?: string; turnaroundMinutes?: number; roomId?: string }) {
    requirePermission(p, "radiology.equipment.manage");
    return db.tenant(p.orgId, async (c) => {
      await c.query("insert into equipment(id,org_id,branch_id,name,modalities,required_qualification,turnaround_minutes,room_id) values($1,$2,$3,$4,$5,$6,$7,$8)", [i.id, p.orgId, i.branchId, i.name, i.modalities, i.requiredQualification ?? null, i.turnaroundMinutes ?? 10, i.roomId ?? null]);
      await audit(c, p.orgId, p.userId, "EQUIPMENT_ADDED", "equipment", i.id); return i;
    });
  }

  /**
   * Versioned configuration. Safety rules that ordinary configuration cannot bypass:
   * - entitlements are granted only by a Kiorly admin (an org cannot grant itself a paid or locked capability);
   * - a launch-locked flag turns on only with gate evidence (ADR-024); the clinical-AI flag also needs the manifest's DISABLED default lifted by an AI gate reference;
   * - release policy and retention are validated; retention below the 10-year floor is refused (founder default).
   */
  async function setConfig(p: Principal, key: ConfigKey, value: unknown, reason: string) {
    if (!CONFIG_KEYS.includes(key)) throw new DomainError("UNKNOWN_CONFIG_KEY", key);
    if (!reason?.trim()) throw new DomainError("REASON_REQUIRED", "configuration changes need a reason");
    // which platform merchant receives the money (model A and model B) is set by a Kiorly administrator, never by the centre itself
    if (key === "entitlements" || key === "walk_in_modalities" || key === "kiorly_pay") requireRole(p, "KIORLY_ADMIN");
    else if (!(key === "flags" && p.role === "KIORLY_ADMIN")) requirePermission(p, "radiology.admin");
    validateConfig(key, value, p);
    return db.tenant(p.orgId, async (c) => {
      if (key === "flags" && p.role !== "KIORLY_ADMIN") {
        // GA: a centre runs its own modules (on, or off through flags.disabled), but switching ON a launch-locked flag (a human, regulator or vendor gate:
        // live payments, dictation, teleradiology, ...) is a Kiorly administrator's act; flags already on stay on when the centre edits the others
        const prev = new Set(((await c.query("select value from config_versions where org_id=$1 and key='flags' order by version desc limit 1", [p.orgId])).rows[0]?.value as { enabled?: string[] } | undefined)?.enabled ?? []);
        const locked = new Set(radiologyManifest.featureFlags.filter((f) => f.launchLocked).map((f) => f.key));
        const added = (((value as { enabled?: string[] })?.enabled ?? []) as string[]).filter((f) => locked.has(f) && !prev.has(f));
        if (added.length) throw new DomainError("FORBIDDEN", `only a Kiorly administrator switches on a launch-locked flag (${added.join(", ")})`);
      }
      const cur = await c.query("select coalesce(max(version),0) v from config_versions where org_id=$1 and key=$2", [p.orgId, key]);
      const version = (cur.rows[0].v as number) + 1;
      await c.query("insert into config_versions(org_id,key,version,value,created_by,reason) values($1,$2,$3,$4,$5,$6)", [p.orgId, key, version, JSON.stringify(value), p.userId, reason]);
      await audit(c, p.orgId, p.userId, "CONFIG_CHANGED", "config", key, { version, reason });
      return { key, version };
    });
  }
  function validateConfig(key: ConfigKey, value: unknown, p: Principal) {
    const v = value as Record<string, unknown>;
    if (key === "entitlements") {
      const valid = new Set(radiologyManifest.entitlements.map((e) => e.key));
      if (!Array.isArray(value) || value.some((x) => !valid.has(x as string))) throw new DomainError("INVALID_CONFIG", "unknown entitlement");
    } else if (key === "flags") {
      const defs = new Map(radiologyManifest.featureFlags.map((f) => [f.key, f]));
      const enabled = (v?.enabled ?? []) as string[]; const evidence = (v?.gateEvidence ?? {}) as Record<string, string>;
      for (const f of enabled) {
        const def = defs.get(f); if (!def) throw new DomainError("INVALID_CONFIG", `unknown flag ${f}`);
        if (def.launchLocked && !evidence[f]?.trim()) throw new DomainError("LAUNCH_LOCKED_NEEDS_GATE_EVIDENCE", `${f} needs gate evidence`);
      }
      // world-class features ship ON (contracts 1.56.0); an organisation may switch one OFF here (never a launch-locked flag or a safety control)
      // the master switch is not the centre's to turn off (suspension is the subscription's or a Kiorly administrator's act)
      for (const f of ((v?.disabled ?? []) as string[])) { if (isKuxfKillSwitch(f)) continue; const def = defs.get(f); if (!def || def.launchLocked || f === "radiology.enabled") throw new DomainError("INVALID_CONFIG", `${f} cannot be switched off here`); }
    } else if (key === "release_policy") {
      if (typeof v?.releaseRequiresPayment !== "boolean" || typeof v?.peerReviewRequired !== "boolean") throw new DomainError("INVALID_CONFIG", "release policy needs two booleans");
    } else if (key === "retention") {
      if (typeof v?.imageRetentionYears !== "number" || v.imageRetentionYears < 10) throw new DomainError("RETENTION_BELOW_FLOOR", "retention floor is 10 years");
    } else if (key === "walk_in_modalities") {
      // country policy, not an organisation choice (FD-R03): role enforced in setConfig
      if (!Array.isArray(value)) throw new DomainError("INVALID_CONFIG", "list of modality ids");
    } else if (key === "fi_thresholds") {
      try { parseThresholds(value); } catch (e) { throw new DomainError("INVALID_CONFIG", (e as Error).message); }
    } else if (key === "cost_inputs") {
      try { parseCostInputs(value); } catch (e) { throw new DomainError("INVALID_CONFIG", (e as Error).message); }
    } else if (key === "imaging_storage_quota") {
      try { parseQuota(value); } catch (e) { throw new DomainError("INVALID_CONFIG", (e as Error).message); }
    } else if (key === "imaging_cost_rates") {
      try { parseCostRates(value); } catch (e) { throw new DomainError("INVALID_CONFIG", (e as Error).message); }
    } else if (key === "screening_rules") {
      if (!Array.isArray(value)) throw new DomainError("INVALID_CONFIG", "list of rules");
    } else if (key === "procedure_code_map") {
      checkCodeMap(value); // E20: the centre's reviewed mappings of its procedure codes to a standard code system
    } else if (key === "ledger_vat") {
      checkLedgerVat(value); // S18: the centre's VAT categories and tax number as its accountant gives them (no filing, ADR-011)
    } else if (key === "protocols") {
      checkProtocolConfig(value); // R04: modalities needing a protocol and the centre's protocol library
    } else if (key === "dose_reference_levels") {
      checkReferenceLevels(value); // R03: set by the centre's physicist, with basis
    } else if (key === "prep_instructions") {
      checkPrepConfig(value); // R11: the centre's own AR/EN preparation text per service or modality
    } else if (key === "inventory_kits") {
      // S10: consumables used per procedure (service code -> stock items and quantities)
      if (!v || typeof v !== "object" || Array.isArray(v) || Object.values(v).some((lines) => !Array.isArray(lines) || (lines as { sku?: unknown; qty?: unknown }[]).some((l) => typeof l.sku !== "string" || !Number.isInteger(l.qty) || (l.qty as number) < 1)))
        throw new DomainError("INVALID_CONFIG", "kits: { serviceCode: [{ sku, qty }] }");
    } else if (key === "dsr_policy") {
      // S19: counsel's response and extension periods for data-subject requests in this market
      if (typeof v?.market !== "string" || !Number.isInteger(v.responseDays) || (v.responseDays as number) < 1 || (v.responseDays as number) > 90 || !Number.isInteger(v.extensionDays) || (v.extensionDays as number) < 0 || (v.extensionDays as number) > 90) throw new DomainError("INVALID_CONFIG", "dsr policy: market, responseDays 1-90, extensionDays 0-90");
    } else if (key === "retention_rules") {
      // S19: retention periods per record type, each approved by counsel (none ship; without one, records are kept)
      if (!Array.isArray(value) || (value as Record<string, unknown>[]).some((r) => typeof r.recordType !== "string" || typeof r.market !== "string" || !(r.months === null || (Number.isInteger(r.months) && (r.months as number) >= 12)) || !["CREATED", "LAST_ACTIVITY", "CLOSED"].includes(r.from as string) || typeof r.basis !== "string" || typeof r.approvedBy !== "string" || !(r.approvedBy as string).trim()))
        throw new DomainError("INVALID_CONFIG", "retention rules: market, recordType, months (12 or more, or null = keep), from, basis and approvedBy (counsel)");
    } else if (key === "capacity") {
      // S09: opening minutes per machine and day (utilisation denominator); without it utilisation is "no data"
      if (!Number.isInteger(v?.minutesPerEquipmentPerDay) || (v.minutesPerEquipmentPerDay as number) < 30 || (v.minutesPerEquipmentPerDay as number) > 1440) throw new DomainError("INVALID_CONFIG", "minutesPerEquipmentPerDay must be 30 to 1440");
    } else if (key === "tat_targets") {
      // R10: report turnaround targets in minutes per priority (the centre's own)
      for (const [k, m] of Object.entries(v ?? {})) if (!["STAT", "URGENT", "ROUTINE"].includes(k) || !Number.isInteger(m) || (m as number) < 5 || (m as number) > 60 * 24 * 30) throw new DomainError("INVALID_CONFIG", "targets: STAT, URGENT, ROUTINE in minutes (5 to 43200)");
    } else if (key === "booking_deposit") {
      // S01: the deposit a held online booking records as due (never charged here; live payments stay under radiology.kiorly_pay)
      const k = v?.kind;
      if (!(k === "NONE" || (k === "FIXED" && Number.isInteger(v.amountMinor) && (v.amountMinor as number) >= 0) || (k === "PERCENT" && typeof v.percent === "number" && (v.percent as number) > 0 && (v.percent as number) <= 100))) throw new DomainError("INVALID_CONFIG", "deposit policy: NONE, FIXED {amountMinor} or PERCENT {percent 1-100}");
    } else if (key === "structured_followup") {
      // R02: the centre's own follow-up per coded category, each approved by a named clinician (E-10); Kiorly ships none
      checkFollowupRules(value as never);
    } else if (key === "contrast_safety") {
      // R05: the centre radiologist's eGFR thresholds (safety rule; Kiorly ships none, so contrast exams stop until these are approved)
      checkContrastPolicy(v as never);
    } else if (key === "credential_rules") {
      // S12: which credential kinds a right needs (each requirement: anyOf kinds, optional scope); a centre can only add requirements on top of the defaults
      const KINDS = ["PROFESSIONAL_LICENCE", "SYNDICATE_REGISTRATION", "SPECIALTY_CERTIFICATE", "RADIATION_SAFETY", "CPR_BLS", "OTHER"];
      if (!v || typeof v !== "object" || Array.isArray(v)) throw new DomainError("INVALID_CONFIG", "credential rules by right");
      for (const [right, rule] of Object.entries(v)) {
        const r = rule as { right?: string; requires?: { anyOf?: string[]; scope?: string }[] };
        if (!["report-signing", "screening-rule-approval"].includes(right) || r.right !== right || !Array.isArray(r.requires) || !r.requires.length || r.requires.some((q) => !Array.isArray(q.anyOf) || !q.anyOf.length || q.anyOf.some((k) => !KINDS.includes(k))))
          throw new DomainError("INVALID_CONFIG", `invalid credential rule for ${right}`);
        if (!r.requires.some((q) => q.anyOf!.length === 1 && q.anyOf![0] === "PROFESSIONAL_LICENCE")) throw new DomainError("INVALID_CONFIG", "a right always needs the professional licence");
      }
    } else if (key === "kiorly_pay") {
      const id = (x: unknown) => x === undefined || (typeof x === "string" && /^[A-Za-z0-9_.:-]{1,120}$/.test(x));
      if (!v || typeof v !== "object" || !id(v.standaloneMerchantId) || !id(v.marketplaceMerchantId)) throw new DomainError("INVALID_CONFIG", "merchant ids are 1 to 120 safe characters");
      if (v.standaloneMerchantId && v.standaloneMerchantId === v.marketplaceMerchantId) throw new DomainError("INVALID_CONFIG", "model A and model B use different merchants");
      if (v.currency !== undefined && !/^[A-Z]{3}$/.test(String(v.currency))) throw new DomainError("INVALID_CONFIG", "currency is an ISO 4217 code");
      if (v.country !== undefined && !/^[A-Z]{2}$/.test(String(v.country))) throw new DomainError("INVALID_CONFIG", "country is an ISO 3166-1 alpha-2 code");
    } else if (key === "comms_hub") {
      // ADR-101 per-organisation mode under radiology.comms_via_hub: shadow (legacy sends, hub gets dryRun) or primary (hub sends, legacy skipped)
      if (!["shadow", "primary"].includes(String(v?.mode))) throw new DomainError("INVALID_CONFIG", "mode is shadow or primary");
    }
  }
  async function rollbackConfig(p: Principal, key: ConfigKey, toVersion: number, reason: string) {
    requirePermission(p, "radiology.admin");
    if (key === "entitlements") requireRole(p, "KIORLY_ADMIN");
    const old = await db.tenant(p.orgId, async (c) => (await c.query("select value from config_versions where org_id=$1 and key=$2 and version=$3", [p.orgId, key, toVersion])).rows[0]);
    if (!old) throw new DomainError("NOT_FOUND", "config version");
    return setConfig(p, key, old.value, `rollback to v${toVersion}: ${reason}`);
  }
  async function configHistory(p: Principal, key: ConfigKey) {
    requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => (await c.query("select version,value,created_by,reason,created_at from config_versions where org_id=$1 and key=$2 order by version", [p.orgId, key])).rows);
  }

  async function loadContext(c: Tx, p: Principal, scope: { branchId: string; departmentId: string; serviceId?: string }): Promise<OperatingContext> {
    const org = (await c.query("select * from organizations where id=$1", [p.orgId])).rows[0];
    if (!org) throw new DomainError("NOT_FOUND", "organization");
    const br = (await c.query("select marketplace_enabled from branches where id=$1", [scope.branchId])).rows[0];
    const dep = (await c.query("select marketplace_enabled from departments where id=$1", [scope.departmentId])).rows[0];
    const svc = scope.serviceId ? (await c.query("select marketplace_enabled from services where id=$1", [scope.serviceId])).rows[0] : { marketplace_enabled: true };
    if (!br || !dep || !svc) throw new DomainError("NOT_FOUND", "scope");
    const ent = await getConfig<string[]>(c, p.orgId, "entitlements", []);
    // GA: the effective flags (defaults ON unless switched off; launch-locked only with their gate), not only the explicit enabled list
    const eff = await effectiveFlags(c, p.orgId);
    return {
      structure: org.structure, kiorly: org.kiorly, country: org.country, grantedEntitlements: ent, enabledFlags: Object.keys(eff).filter((k) => eff[k]),
      hostOrganizationVerticals: org.host_verticals,
      marketplaceSwitches: { organization: org.marketplace_enabled, branch: br.marketplace_enabled, department: dep.marketplace_enabled, service: svc.marketplace_enabled },
      kiorlyReachable: true,
    };
  }

  /** Effective capabilities and marketplace decision for a scope, resolved by the framework (one code path for all four modes). */
  async function operatingMode(p: Principal, scope: { branchId: string; departmentId: string; serviceId?: string }) {
    requirePermission(p, "radiology.view", scope.departmentId);
    return db.tenant(p.orgId, async (c) => {
      const ctx = await loadContext(c, p, scope);
      return { mode: resolveOperatingMode(radiologyManifest, ctx), marketplace: marketplaceDecision(radiologyManifest, ctx) };
    });
  }

  /**
   * contracts 1.39.0: the branch's facility and radiation licence numbers and last valid days, as the centre records them (shown to Kiorly on the partner
   * Facility). Each field is optional; null clears it. Never verified with a regulator here; every change is audited with a reason.
   */
  async function setBranchLicences(p: Principal, branchId: string, i: { licenceNo?: unknown; licenceValidUntil?: unknown; radiationLicenceNo?: unknown; radiationLicenceValidUntil?: unknown; reason?: unknown }) {
    requirePermission(p, "radiology.admin");
    if (typeof i.reason !== "string" || i.reason.trim().length < 3) throw new DomainError("REASON_REQUIRED", "reason required");
    const no = (v: unknown, name: string) => { if (v === undefined || v === null) return null; if (typeof v === "string" && /^[A-Za-z0-9 ./_-]{1,64}$/.test(v) && v.trim()) return v.trim(); throw new DomainError("INVALID_INPUT", `${name} must be 1 to 64 letters, digits, spaces or . / _ -`); };
    const day = (v: unknown, name: string) => { if (v === undefined || v === null) return null; if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v)) return v; throw new DomainError("INVALID_INPUT", `${name} must be a date YYYY-MM-DD`); };
    const vals = [no(i.licenceNo, "licenceNo"), day(i.licenceValidUntil, "licenceValidUntil"), no(i.radiationLicenceNo, "radiationLicenceNo"), day(i.radiationLicenceValidUntil, "radiationLicenceValidUntil")];
    return db.tenant(p.orgId, async (c) => {
      const r = await c.query("update branches set licence_no=$2, licence_valid_until=$3, radiation_licence_no=$4, radiation_licence_valid_until=$5 where id=$1", [branchId, ...vals]);
      if (!r.rowCount) throw new DomainError("NOT_FOUND", "branch");
      await audit(c, p.orgId, p.userId, "BRANCH_LICENCES_RECORDED", "branch", branchId, { reason: (i.reason as string).trim(), licenceNo: vals[0], licenceValidUntil: vals[1], radiationLicenceNo: vals[2], radiationLicenceValidUntil: vals[3] });
      return { branchId, licenceNo: vals[0], licenceValidUntil: vals[1], radiationLicenceNo: vals[2], radiationLicenceValidUntil: vals[3] };
    });
  }

  type Level = "organization" | "branch" | "department" | "service";
  /** Switch marketplace connectivity at any level without redeploy. Disabling never cancels or deletes in-flight work. */
  async function setMarketplaceSwitch(p: Principal, level: Level, id: string, enabled: boolean, reason: string) {
    requirePermission(p, "radiology.admin");
    if (!reason?.trim()) throw new DomainError("REASON_REQUIRED", "reason required");
    const table = ({ organization: "organizations", branch: "branches", department: "departments", service: "services" } as Record<string, string>)[level];
    if (!table) throw new DomainError("INVALID_INPUT", "level must be organization, branch, department or service");
    return db.tenant(p.orgId, async (c) => {
      const r = await c.query(`update ${table} set marketplace_enabled=$2 where id=$1`, [id, enabled]);
      if (!r.rowCount) throw new DomainError("NOT_FOUND", level);
      const inflight = await c.query("select count(*)::int n from bookings where channel='KIORLY' and state in ('REQUESTED','CONFIRMED','CHECKED_IN')");
      await audit(c, p.orgId, p.userId, enabled ? "MARKETPLACE_ENABLED" : "MARKETPLACE_DISABLED", level, id, { reason, inFlightKept: inflight.rows[0].n });
      return { level, id, enabled, inFlightBookingsKept: inflight.rows[0].n as number };
    });
  }

  // ---- Patients (radiology-local registry; integrated departments reuse the host organisation's registry through the Patient port) ----
  /**
   * Booking intake. Strong identifiers (externalPatientKey / national-id) may auto-reuse.
   * Phone+name+DOB is only a suggestion: staff must send confirmPatientKey equal to the candidate
   * before imaging can attach (wrong-patient / twin / shared-phone hazard). Shared phone with a
   * different person creates a new record and audits SHARED_PHONE_NEW_RECORD.
   */
  type RegisterInput = {
    fullName: string;
    dob: string;
    phone?: string;
    sex?: "M" | "F";
    registration?: RegistrationInput;
    nationalId?: string;
    externalPatientKey?: string;
    confirmNotDuplicate?: string;
    /** Required when reuse would be PHONE_NAME_DOB — must equal the suggested patient_key. */
    confirmPatientKey?: string;
  };
  async function registerPatient(p: Principal, i: RegisterInput) { return registerPatientCore(p, i, {}); }

  /**
   * Same intake, with two INTERNAL options for the Kiorly Passport scan (never reachable from a request body):
   * `passportRef` is stored on the new patient; `noReuse` refuses the silent reuse (PATIENT_ALREADY_EXISTS) because the staff member chose to CREATE after seeing the candidates.
   */
  async function registerPatientCore(p: Principal, i: RegisterInput, o: { passportRef?: string; noReuse?: boolean }) {
    requirePermission(p, "radiology.register");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(i.dob ?? "")) throw new DomainError("DOB_INVALID", "dob must be YYYY-MM-DD");
    if (i.sex !== undefined && i.sex !== "M" && i.sex !== "F") throw new DomainError("SEX_INVALID", "sex must be M or F");
    const mode = i.registration ? assessRegistration("radiology", { name: i.fullName, dob: i.dob, sex: i.sex }, i.registration) : null;
    if (mode && !mode.ok) throw new DomainError("REGISTRATION_INCOMPLETE", `missing for this registration: ${mode.missing.join(", ")}`);
    const nid = i.nationalId ? validateNationalIdOrThrow(i.nationalId) : null;
    // Shared radiology registration policy (study identity): name, date of birth and sex. A valid national ID supplies sex; nothing else is filled in.
    const sex = i.sex ?? nid?.sex;
    const a = assessCompleteness({ nameEn: i.fullName, dob: i.dob, ...(sex === "M" ? { sex: "male" } : sex === "F" ? { sex: "female" } : {}) } as PatientRecord, DEFAULT_ONBOARDING_POLICIES.radiology, "standard");
    if (a.blocking) throw Object.assign(new DomainError("PATIENT_INCOMPLETE", "name, date of birth and sex are needed to register a patient for imaging"), { missing: a.missingRequired });
    return db.tenant(p.orgId, async (c) => {
      const orgCode = await ident.orgCodeOf(c, p.orgId);
      const r = await ident.resolveExisting(c, p.orgId, orgCode, i, nid);
      if (r.reuse && o.noReuse) throw new DomainError("PATIENT_ALREADY_EXISTS", `a patient matching these details is already registered (${r.reuse.patient_key}): link it instead of creating a new record`);
      if (r.reuse) {
        // Demographic phone+name+DOB match is ambiguous (twins, shared contacts, Arabic variants) —
        // require explicit operator confirmation of the patient_key before reuse/attach.
        if (r.reusedBy === "PHONE_NAME_DOB") {
          const confirmed = i.confirmPatientKey?.trim();
          if (!confirmed || confirmed !== r.reuse.patient_key) {
            throw Object.assign(
              new DomainError(
                "PATIENT_MATCH_CONFIRMATION_REQUIRED",
                "a patient with the same phone, name and date of birth already exists — confirm the patient key before attaching studies",
              ),
              { candidates: [r.reuse.patient_key], suggestedBy: "PHONE_NAME_DOB" },
            );
          }
        }
        await audit(c, p.orgId, p.userId, "PATIENT_REUSED", "patient", r.reuse.patient_key, {
          by: r.reusedBy,
          confirmed: r.reusedBy === "PHONE_NAME_DOB",
        });
        return { patientKey: r.reuse.patient_key, duplicateCandidates: [] as string[], reused: true, reusedBy: r.reusedBy };
      }
      const dup = r.samePhone.filter((x) => (x.dob instanceof Date ? x.dob.toISOString().slice(0, 10) : String(x.dob).slice(0, 10)) === i.dob);
      // without a number on one side, the same name and date of birth is what staff have to rule out
      const phone = i.phone?.trim() || null;
      const sameName = (await c.query("select patient_key from patients where org_id=$1 and dob=$2 and lower(full_name)=lower($3) and ($4 or phone_hash is null) limit 10", [p.orgId, i.dob, i.fullName.trim(), !phone])).rows as { patient_key: string }[];
      const suspects = [...new Set([...dup, ...sameName].map((x) => x.patient_key))];
      if (suspects.length && !i.confirmNotDuplicate?.trim()) throw Object.assign(new DomainError("DUPLICATE_SUSPECTED", "a patient with the same date of birth and phone or name exists"), { candidates: suspects });
      const key = i.externalPatientKey ?? ident.newPatientKey();
      const phoneHash = phone ? sha(`${orgCode}:${canonicalPhoneDigits(phone)}`) : null;
      await c.query("insert into patients(id,org_id,patient_key,full_name,dob,phone_hash,sex,national_id_hash,national_id_last4,kiorly_passport_ref,registration) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
        [randomUUID(), p.orgId, key, i.fullName, i.dob, phoneHash, i.sex ?? nid?.sex ?? null, nid ? nidHashFor(d.identityKey, orgCode, nid.nid) : null, nid ? nid.nid.slice(-4) : null, o.passportRef ?? null, mode?.ok ? JSON.stringify(mode.registration) : null]);
      await audit(c, p.orgId, p.userId, o.passportRef ? "PATIENT_REGISTERED_FROM_PASSPORT" : "PATIENT_REGISTERED", "patient", key, suspects.length ? { duplicateOverride: i.confirmNotDuplicate } : {});
      await ident.auditSharedPhone(c, p, key, r.samePhone, "booking_intake");
      // ADR-110 evaluate-only after local registration (flag OFF → no-op; never sends).
      try {
        const flags = await effectiveFlags(c, p.orgId).catch(() => ({} as Record<string, boolean>));
        const { MarketplaceAcquisitionEvaluateService } = await import("./marketplace-acquisition/marketplace-acquisition-evaluate.ts");
        new MarketplaceAcquisitionEvaluateService({
          isEnabled: (flag: string) => !!flags[flag],
        }).afterLocalRegistration({
          orgId: p.orgId,
          patientId: key,
          market: "EG",
          // Desk-entered phone ≠ verified ownership; Passport-linked patients set phoneVerified at that path.
          phoneVerified: false,
        });
      } catch {
        /* fail-open: registration must never block on acquisition evaluate */
      }
      return { patientKey: key, duplicateCandidates: suspects, reused: false, reusedBy: undefined };
    });
  }

  async function auditTrail(p: Principal) {
    requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => (await c.query("select action,entity,entity_id,actor,at from audit_log where org_id=$1 order by id", [p.orgId])).rows);
  }

  return { provisionOrganization, addBranch, setBranchLicences, addDepartment, addService, addEquipment, setConfig, rollbackConfig, configHistory, operatingMode, setMarketplaceSwitch, registerPatient, registerPatientCore, auditTrail, loadContext };
}
