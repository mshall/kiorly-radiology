import { isCapabilityId, CAPABILITY_CATALOGUE } from "./capabilities.ts";
import { FRAMEWORK_VERSION, MANIFEST_SCHEMA_VERSION, enabledFlagKey, marketplaceFlagKey } from "./manifest.ts";
import type { VerticalManifest } from "./manifest.ts";
import { parseSemver, satisfies } from "./semver.ts";

export interface Issue { path: string; code: string; message: string }

const ID_RE = /^[a-z][a-z0-9-]{1,31}$/;
const KEY_RE = /^[a-z][a-z0-9_.-]*$/;
const EVENT_RE = /^[A-Z][A-Za-z0-9]+$/;
/** Legacy integration event names (Clinic's original UPPER_SNAKE events in kiorex-contracts). New events are PascalCase. */
const LEGACY_EVENT_RE = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/;
const LIVE: ReadonlySet<string> = new Set(["BETA", "GA"]);
const COUNTRY_RE = /^([A-Z]{2}|\*)$/;

function dupes(values: string[]): string[] {
  const seen = new Set<string>(); const d = new Set<string>();
  for (const v of values) (seen.has(v) ? d : seen).add(v);
  return [...d];
}

/** Structural and safety validation of a manifest. Pure; never throws on bad input. */
export function validateManifest(m: VerticalManifest): Issue[] {
  const out: Issue[] = [];
  const add = (path: string, code: string, message: string) => out.push({ path, code, message });

  if (m.manifestSchemaVersion !== MANIFEST_SCHEMA_VERSION) add("manifestSchemaVersion", "SCHEMA_VERSION", `expected ${MANIFEST_SCHEMA_VERSION}`);
  if (!ID_RE.test(m.id ?? "")) add("id", "ID_FORMAT", "vertical id must be kebab-case, 2 to 32 chars");
  if (!m.displayName?.en || !m.displayName?.ar) add("displayName", "NAME_BILINGUAL", "English and Arabic display names are required");
  if (!parseSemver(m.version ?? "")) add("version", "SEMVER", "version must be x.y.z");
  const fw = satisfies(FRAMEWORK_VERSION, m.frameworkRange ?? "");
  if (fw === null) add("frameworkRange", "RANGE_FORMAT", "malformed framework range");
  else if (fw === false) add("frameworkRange", "FRAMEWORK_INCOMPATIBLE", `framework ${FRAMEWORK_VERSION} is outside ${m.frameworkRange}`);
  if (!m.organizationTypes?.length) add("organizationTypes", "ORG_TYPES", "at least one organisation type");
  if (!m.countries?.length || m.countries.some((c) => !COUNTRY_RE.test(c))) add("countries", "COUNTRIES", "ISO alpha-2 codes or *");

  for (const c of m.capabilities ?? []) if (!isCapabilityId(c)) add("capabilities", "UNKNOWN_CAPABILITY", `unknown capability ${String(c)}`);
  for (const d of dupes(m.capabilities ?? [])) add("capabilities", "DUPLICATE", `duplicate capability ${d}`);

  const permKeys = (m.permissions ?? []).map((p) => p.key);
  for (const k of permKeys) {
    if (!KEY_RE.test(k)) add("permissions", "PERMISSION_FORMAT", `bad permission key ${k}`);
    else if (!k.startsWith(`${m.id}.`)) add("permissions", "PERMISSION_NAMESPACE", `permission ${k} must start with ${m.id}.`);
  }
  for (const d of dupes(permKeys)) add("permissions", "DUPLICATE", `duplicate permission ${d}`);

  if (!(m.entitlements ?? []).some((e) => e.key === `${m.id}.access`)) add("entitlements", "ACCESS_ENTITLEMENT", `declare the base entitlement ${m.id}.access`);
  for (const e of m.entitlements ?? []) if (!e.key.startsWith(`${m.id}.`)) add("entitlements", "ENTITLEMENT_NAMESPACE", `entitlement ${e.key} must start with ${m.id}.`);

  for (const f of m.featureFlags ?? []) {
    if (!f.key.startsWith(`${m.id}.`)) add("featureFlags", "FLAG_NAMESPACE", `flag ${f.key} must start with ${m.id}.`);
    if (f.defaultOn && f.launchLocked) add("featureFlags", "LOCKED_FLAG_ON", `launch-locked flag ${f.key} cannot default on`);
    if (f.defaultOn && (m.status === "SCAFFOLD" || m.status === "BUILD")) add("featureFlags", "UNFINISHED_FLAG_ON", `flag ${f.key} cannot default on while the vertical is ${m.status}`);
  }
  for (const d of dupes((m.featureFlags ?? []).map((f) => f.key))) add("featureFlags", "DUPLICATE", `duplicate flag ${d}`);

  const permSet = new Set(permKeys);
  for (const n of m.navigation ?? []) if (!permSet.has(n.permission)) add("navigation", "NAV_PERMISSION", `navigation ${n.id} references undeclared permission ${n.permission}`);
  for (const w of m.dashboardWidgets ?? []) if (!permSet.has(w.permission)) add("dashboardWidgets", "WIDGET_PERMISSION", `widget ${w.id} references undeclared permission ${w.permission}`);

  for (const ev of m.events ?? []) {
    const legacyOk = LIVE.has(m.status) && LEGACY_EVENT_RE.test(ev.name);
    if (!EVENT_RE.test(ev.name) && !legacyOk) add("events", "EVENT_NAME", `event ${ev.name} must be PascalCase (UPPER_SNAKE only for existing events of a live vertical)`);
    if (!parseSemver(ev.version)) add("events", "EVENT_VERSION", `event ${ev.name} version must be x.y.z`);
  }
  for (const d of dupes((m.events ?? []).map((e) => e.name))) add("events", "DUPLICATE", `duplicate event ${d}`);

  if (m.marketplace?.eligible) {
    if (!(m.capabilities ?? []).includes("marketplace-publishing")) add("marketplace", "MARKETPLACE_CAPABILITY", "marketplace eligible verticals must consume marketplace-publishing");
    if (!m.marketplace.requiresProviderVerification) add("marketplace", "VERIFICATION_REQUIRED", "marketplace eligibility requires provider verification (fail-safe)");
    if (!m.marketplace.serviceTypes?.length) add("marketplace", "SERVICE_TYPES", "marketplace eligible verticals publish at least one service type");
  } else if ((m.capabilities ?? []).includes("marketplace-publishing")) add("marketplace", "MARKETPLACE_ELIGIBILITY", "marketplace-publishing consumed but vertical is not marketplace eligible");
  for (const s of m.marketplace?.serviceTypes ?? []) if (!(m.serviceCatalogTypes ?? []).includes(s)) add("marketplace", "SERVICE_TYPE_UNKNOWN", `marketplace service type ${s} is not in serviceCatalogTypes`);

  for (const i of m.integrations ?? []) if (i.validationStatus === "HARDWARE_VALIDATED") add("integrations", "VALIDATION_CLAIM", `integration ${i.id} claims HARDWARE_VALIDATED; set only through the evidence process, never in a manifest`);

  if (m.safety?.clinicalAiDefault !== "DISABLED") add("safety.clinicalAiDefault", "CLINICAL_AI", "clinical AI must default to DISABLED");
  // KVF 1.1: a live product may already split AI into several switches (for example clinic.ai_scribe); each must be its own flag.
  const isAiFlag = (k: string) => k === `${m.id}.ai` || k.startsWith(`${m.id}.ai_`) || k.startsWith(`${m.id}.ai.`);
  if ((m.capabilities ?? []).includes("ai-integration") && !(m.featureFlags ?? []).some((f) => isAiFlag(f.key))) add("featureFlags", "AI_FLAG", `consuming ai-integration requires the flag ${m.id}.ai (or ${m.id}.ai_<feature>)`);
  if (m.status === "SCAFFOLD" && m.marketplace?.eligible && (m.featureFlags ?? []).some((f) => f.defaultOn)) add("status", "SCAFFOLD_ENABLED", "scaffold verticals cannot be enabled");

  const flagKeys = new Set((m.featureFlags ?? []).map((f) => f.key));
  const master = enabledFlagKey(m);
  if (master === null) {
    if (!LIVE.has(m.status)) add("flagBindings.enabled", "MASTER_FLAG_REQUIRED", "only BETA or GA verticals may run without a master flag");
  } else if (!flagKeys.has(master)) add("flagBindings.enabled", "MASTER_FLAG_UNDECLARED", `master flag ${master} is not declared in featureFlags`);
  if (m.marketplace?.eligible && !flagKeys.has(marketplaceFlagKey(m))) add("flagBindings.marketplace", "MARKETPLACE_FLAG_UNDECLARED", `marketplace flag ${marketplaceFlagKey(m)} is not declared in featureFlags`);
  if (m.productKey !== undefined && !/^[a-z][a-z0-9-]{1,40}$/.test(m.productKey)) add("productKey", "PRODUCT_KEY", "productKey must be kebab-case");

  for (const d of m.dependsOn ?? []) {
    if (!ID_RE.test(d.vertical)) add("dependsOn", "DEP_ID", `bad dependency id ${d.vertical}`);
    if (d.vertical === m.id) add("dependsOn", "DEP_SELF", "a vertical cannot depend on itself");
    if (satisfies("1.0.0", d.range) === null) add("dependsOn", "DEP_RANGE", `bad range ${d.range}`);
  }
  return out;
}

export function capabilityOwner(id: keyof typeof CAPABILITY_CATALOGUE): string { return CAPABILITY_CATALOGUE[id].owner; }
