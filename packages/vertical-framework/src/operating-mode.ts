import { CAPABILITY_CATALOGUE } from "./capabilities.ts";
import type { CapabilityId } from "./capabilities.ts";
import type { OrganizationType, VerticalManifest } from "./manifest.ts";
import { enabledFlagKey, marketplaceFlagKey } from "./manifest.ts";
import { connectivityOf, reachableOf } from "./contract-wire.ts";

/**
 * The two independent operating dimensions (spec 3.3):
 *   A: structure  = INDEPENDENT_ORGANIZATION | INTEGRATED_DEPARTMENT
 *   B: connectivity = CONNECTED | DISCONNECTED (to Kiorly)
 * All four combinations go through THIS resolver; there is no per-mode code path in the domain engines.
 */
export type KiorlyConnectivity = "CONNECTED" | "DISCONNECTED";

export interface MarketplaceSwitches { organization: boolean; branch: boolean; department: boolean; service: boolean }

export interface OperatingContext {
  structure: OrganizationType;
  kiorly: KiorlyConnectivity;
  country: string;
  /** Entitlements granted by the subscription kernel. */
  grantedEntitlements: string[];
  /** Flags resolved by the control plane for this scope (global, market, org). */
  enabledFlags: string[];
  /** Verticals already active in the host organisation (integrated departments share its administration). */
  hostOrganizationVerticals?: string[];
  marketplaceSwitches: MarketplaceSwitches;
  /** Runtime reachability. It can never remove a non-marketplace capability (spec 3.1). */
  kiorlyReachable?: boolean;
}

export interface Blocked { capability: CapabilityId; reason: string }
export interface ResolvedMode {
  verticalAvailable: boolean;
  unavailableReasons: string[];
  effectiveCapabilities: CapabilityId[];
  blockedCapabilities: Blocked[];
  patientRegistry: "OWN" | "HOST_ORGANIZATION_SHARED";
  billing: "OWN" | "HOST_CONSOLIDATABLE";
  staffAdministration: "OWN" | "HOST_SHARED";
  marketplaceActive: boolean;
  /** Always false: no Kiorly workflow has a hard Kiorly dependency. Asserted by tests across the four combinations. */
  hardKiorlyDependency: false;
}

export function resolveOperatingMode(m: VerticalManifest, ctx: OperatingContext): ResolvedMode {
  const reasons: string[] = [];
  if (m.status === "SCAFFOLD") reasons.push("SCAFFOLD_NEVER_ENABLED");
  if (!m.organizationTypes.includes(ctx.structure)) reasons.push("ORGANIZATION_TYPE_NOT_SUPPORTED");
  if (!(m.countries.includes("*") || m.countries.includes(ctx.country))) reasons.push("COUNTRY_NOT_SUPPORTED");
  if (!ctx.grantedEntitlements.includes(`${m.id}.access`)) reasons.push("NOT_ENTITLED");
  const master = enabledFlagKey(m);
  if (master !== null && !ctx.enabledFlags.includes(master)) reasons.push("VERTICAL_FLAG_OFF");
  if (ctx.structure === "INTEGRATED_DEPARTMENT" && !(ctx.hostOrganizationVerticals?.length)) reasons.push("NO_HOST_ORGANIZATION");

  const available = reasons.length === 0;
  const effective: CapabilityId[] = []; const blocked: Blocked[] = [];
  const market = marketplaceDecision(m, ctx);
  for (const c of m.capabilities) {
    if (!available) { blocked.push({ capability: c, reason: reasons[0] as string }); continue; }
    if (CAPABILITY_CATALOGUE[c].marketplaceFacing) {
      if (market.acceptNew) effective.push(c);
      else blocked.push({ capability: c, reason: market.reasons[0] ?? "MARKETPLACE_OFF" });
    } else effective.push(c);
  }
  const integrated = ctx.structure === "INTEGRATED_DEPARTMENT";
  return {
    verticalAvailable: available,
    unavailableReasons: reasons,
    effectiveCapabilities: effective,
    blockedCapabilities: blocked,
    patientRegistry: integrated ? "HOST_ORGANIZATION_SHARED" : "OWN",
    billing: integrated ? "HOST_CONSOLIDATABLE" : "OWN",
    staffAdministration: integrated ? "HOST_SHARED" : "OWN",
    marketplaceActive: available && market.acceptNew,
    hardKiorlyDependency: false,
  };
}

export interface MarketplaceDecision {
  /** Whether NEW marketplace bookings may be accepted. Most restrictive level wins. */
  acceptNew: boolean;
  reasons: string[];
  /** Fixed policy for work already in progress when marketplace connectivity is switched off (spec 14). */
  inFlight: InFlightPolicy;
}
export interface InFlightPolicy {
  keepExistingAppointments: true;
  keepUnsettledTransactions: true;
  keepAuditRecords: true;
  keepClinicalObligations: true;
  /** Patients with existing marketplace bookings are told through the normal notification engine. */
  notifyAffectedPatients: true;
}
const IN_FLIGHT: InFlightPolicy = { keepExistingAppointments: true, keepUnsettledTransactions: true, keepAuditRecords: true, keepClinicalObligations: true, notifyAffectedPatients: true };

export function marketplaceDecision(m: VerticalManifest, ctx: OperatingContext): MarketplaceDecision {
  const r: string[] = [];
  if (!m.marketplace.eligible) r.push("VERTICAL_NOT_MARKETPLACE_ELIGIBLE");
  if (m.status === "SCAFFOLD") r.push("SCAFFOLD_NEVER_ENABLED");
  if (connectivityOf(ctx) !== "CONNECTED") r.push("KIORLY_DISCONNECTED");
  if (!ctx.enabledFlags.includes(marketplaceFlagKey(m))) r.push("MARKETPLACE_FLAG_OFF");
  const s = ctx.marketplaceSwitches;
  if (!s.organization) r.push("ORGANIZATION_SWITCH_OFF");
  if (!s.branch) r.push("BRANCH_SWITCH_OFF");
  if (!s.department) r.push("DEPARTMENT_SWITCH_OFF");
  if (!s.service) r.push("SERVICE_SWITCH_OFF");
  // Runtime unreachability pauses NEW marketplace intake only; it is not a configuration reason.
  if (reachableOf(ctx) === false && r.length === 0) r.push("KIORLY_UNREACHABLE");
  return { acceptNew: r.length === 0, reasons: r, inFlight: IN_FLIGHT };
}
