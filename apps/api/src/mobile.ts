import { DomainError } from "@kiorly/radiology-domain";
import { effectiveFlags } from "./pacs-integration.ts";
import { kuxfFlags } from "./kuxf-flags.ts";
import type { Db } from "./db.ts";
import type { Principal } from "./auth.ts";
import { requirePermission } from "./auth.ts";

/**
 * Staff mobile app (Kiorly, `com.kiorly.app`) backend-for-frontend for Radiology.
 * `GET /v1/mobile/bootstrap` answers the same shape every Kiorly product answers: who, which organisation, which modules, which flags.
 * Modules and flags are derived on the server from the caller's permissions and the organisation's feature flags; the app only presents them.
 * A radiology flag that is absent is OFF; the KUXF kill switches (`kuxf.*`) are always written, true or false. Nothing here returns patient data.
 */
export const MOBILE_MODULES: readonly { key: string; permission: string; screens: readonly string[]; flag?: string }[] = [
  { key: "radiology.schedule", permission: "radiology.view", screens: ["/radiology/schedule"] },
  { key: "radiology.technician", permission: "radiology.acquire", screens: ["/radiology/worklist"] },
  { key: "radiology.reporting", permission: "radiology.report", screens: ["/radiology/worklist", "/radiology/report"] },
  { key: "radiology.critical", permission: "radiology.view", screens: ["/radiology/critical"] },
  // referrals announced by another product (Clinic through Kiorly): only when the launch-locked inbound inbox is on
  { key: "radiology.intake", permission: "radiology.register", screens: ["/radiology/intake"], flag: "radiology.inbound_inbox" },
];

export const DEV_ROLES: Record<string, { permissions: string[]; clinicalRole: Principal["clinicalRole"]; label: string }> = {
  reception: { permissions: ["radiology.view", "radiology.register"], clinicalRole: "RECEPTIONIST", label: "Reception" },
  technician: { permissions: ["radiology.view", "radiology.acquire", "radiology.images.view", "radiology.register"], clinicalRole: "RADIOGRAPHER", label: "Technician" },
  radiologist: { permissions: ["radiology.view", "radiology.screen", "radiology.report", "radiology.sign", "radiology.release", "radiology.images.view", "radiology.acquire"], clinicalRole: "RADIOLOGIST", label: "Radiologist" },
  admin: { permissions: ["radiology.view", "radiology.admin", "radiology.equipment.manage", "radiology.finance.view", "radiology.register"], clinicalRole: undefined, label: "Administrator" },
};

export function mobileApi(db: Db, now: () => string) {
  async function bootstrap(p: Principal) {
    requirePermission(p, "radiology.view");
    return db.tenant(p.orgId, async (c) => {
      const org = (await c.query("select id, name, timezone from organizations where id=$1", [p.orgId])).rows[0];
      if (!org) throw new DomainError("NOT_FOUND", "organisation");
      // GA: the effective flags (defaults, the organisation's switches and launch gates), not only the explicit enabled list
      const eff = await effectiveFlags(c, p.orgId);
      const flags = Object.fromEntries(Object.entries(eff).filter(([, on]) => on).map(([k]) => [k, true]));
      Object.assign(flags, await kuxfFlags(c, p.orgId)); // KUXF kill switches (W436): written true or false, the app treats an absent key as ON
      const masterOn = !!eff["radiology.enabled"];
      const modules = MOBILE_MODULES.map((m) => ({ key: m.key, enabled: masterOn && p.permissions.includes(m.permission) && (!m.flag || (eff[m.flag] ?? false)), screens: [...m.screens] }));
      return {
        apiVersion: 1, product: "radiology", serverTime: now(),
        user: { id: p.userId, name: p.userId, email: "", role: p.clinicalRole ?? p.role, roles: [p.clinicalRole ?? p.role], isOwner: p.permissions.includes("radiology.admin") },
        org: { id: org.id, name: org.name, plan: "PRO", timezone: org.timezone },
        entitlement: { key: "mobile_staff_app", enabled: masterOn, requiredPlan: "PRO", reason: masterOn ? null : "FLAG_OFF" },
        safetyAlertsOnly: false, modules, upgrade: null, permissions: p.permissions, flags, entitlements: masterOn ? ["radiology.access"] : [], device: null,
      };
    });
  }
  /** Development and simulated mode only: lists organisations so the sign-in screen can offer them. Never mounted in production. */
  async function devOrgs() { return db.system((c) => c.query("select id, name from organizations order by name limit 50").then((r) => r.rows.map((x: any) => ({ slug: x.id, name: x.name })))); }
  async function devLogin(orgId: string, role: string, mint: (p: Principal) => string) {
    const r = DEV_ROLES[role]; if (!r) throw new DomainError("DEV_ROLE_UNKNOWN", "unknown role");
    const exists = await db.system((c) => c.query("select 1 from organizations where id=$1", [orgId]).then((x: any) => x.rowCount));
    if (!exists) throw new DomainError("NOT_FOUND", "organisation");
    return { token: mint({ userId: `dev-${role}`, orgId, role: "STAFF", permissions: r.permissions, departmentIds: "*", clinicalRole: r.clinicalRole, ...(role === "radiologist" || role === "technician" ? { credentialStatus: "VERIFIED" as const } : {}) }) };
  }
  return { bootstrap, devOrgs, devLogin };
}
