import { CAPABILITY_CATALOGUE } from "./capabilities.ts";
import type { VerticalManifest, OrganizationType } from "./manifest.ts";
import { enabledFlagKey } from "./manifest.ts";
import { resolveOperatingMode } from "./operating-mode.ts";
import type { OperatingContext } from "./operating-mode.ts";
import { validateManifest } from "./validate.ts";

export interface ConformanceResult { passed: boolean; failures: string[]; checks: number }

const STRUCTURES: OrganizationType[] = ["INDEPENDENT_ORGANIZATION", "INTEGRATED_DEPARTMENT"];

/** The standardized contract test every vertical must pass (spec 4.4 step 10). Covers the four operating combinations. */
export function runConformance(m: VerticalManifest): ConformanceResult {
  const failures: string[] = []; let checks = 0;
  const check = (ok: boolean, msg: string) => { checks++; if (!ok) failures.push(msg); };

  const issues = validateManifest(m);
  check(issues.length === 0, `manifest invalid: ${issues.map((i) => `${i.code}@${i.path}`).join(", ")}`);
  if (issues.length) return { passed: false, failures, checks };

  const country = m.countries.includes("*") ? "EG" : (m.countries[0] as string);
  const allFlags = m.featureFlags.map((f) => f.key);
  const allEnt = m.entitlements.map((e) => e.key);

  for (const structure of m.organizationTypes) {
    for (const kiorex of ["CONNECTED", "DISCONNECTED"] as const) {
      const base: OperatingContext = {
        structure, kiorex, country, grantedEntitlements: allEnt, enabledFlags: allFlags,
        hostOrganizationVerticals: structure === "INTEGRATED_DEPARTMENT" ? ["clinic"] : [],
        marketplaceSwitches: { organization: true, branch: true, department: true, service: true },
        kiorexReachable: true,
      };
      const r = resolveOperatingMode(m, base);
      const tag = `${structure}/${kiorex}`;
      check(r.hardKiorexDependency === false, `${tag}: hard Kiorex dependency`);
      if (m.status === "SCAFFOLD") { check(!r.verticalAvailable, `${tag}: scaffold became available`); continue; }
      check(r.verticalAvailable, `${tag}: not available with everything granted: ${r.unavailableReasons.join(",")}`);
      const nonMarket = m.capabilities.filter((c) => !CAPABILITY_CATALOGUE[c].marketplaceFacing);
      check(nonMarket.every((c) => r.effectiveCapabilities.includes(c)), `${tag}: a non-marketplace capability is missing`);
      if (kiorex === "DISCONNECTED") check(!r.marketplaceActive, `${tag}: marketplace active while disconnected`);
      const down = resolveOperatingMode(m, { ...base, kiorexReachable: false });
      check(nonMarket.every((c) => down.effectiveCapabilities.includes(c)), `${tag}: Kiorex outage removed a non-marketplace capability`);
      check(!down.marketplaceActive, `${tag}: marketplace accepting bookings while Kiorex unreachable`);
      const off = resolveOperatingMode(m, { ...base, enabledFlags: [] });
      if (enabledFlagKey(m) !== null) check(!off.verticalAvailable, `${tag}: available with every flag off`);
      else check(nonMarket.every((c) => off.effectiveCapabilities.includes(c)), `${tag}: base product lost an internal capability with flags off`);
      check(!off.marketplaceActive, `${tag}: marketplace active with every flag off`);
      const noEnt = resolveOperatingMode(m, { ...base, grantedEntitlements: [] });
      check(!noEnt.verticalAvailable, `${tag}: available without entitlement`);
      for (const level of ["organization", "branch", "department", "service"] as const) {
        const sw = resolveOperatingMode(m, { ...base, marketplaceSwitches: { ...base.marketplaceSwitches, [level]: false } });
        check(!sw.marketplaceActive, `${tag}: ${level} switch off did not stop the marketplace`);
        check(nonMarket.every((c) => sw.effectiveCapabilities.includes(c)), `${tag}: ${level} switch off removed internal capability`);
      }
    }
  }
  // Unsupported structure must not resolve as available.
  for (const s of STRUCTURES.filter((x) => !m.organizationTypes.includes(x))) {
    const r = resolveOperatingMode(m, { structure: s, kiorex: "DISCONNECTED", country, grantedEntitlements: allEnt, enabledFlags: allFlags, hostOrganizationVerticals: ["clinic"], marketplaceSwitches: { organization: true, branch: true, department: true, service: true } });
    check(!r.verticalAvailable, `${s}: unsupported structure resolved as available`);
  }
  return { passed: failures.length === 0, failures, checks };
}
