import { DomainError } from "@kiorly/vertical-framework";
import { workOrderOverview } from "@kiorly/dental-domain";
import { effectiveFlags } from "./core.ts";
import type { Deps } from "./core.ts";
import type { Principal } from "./auth.ts";

/**
 * Staff mobile app (Kiorly) backend-for-frontend for Dental. `GET /v1/mobile/bootstrap` answers the shape every Kiorly product answers.
 * Modules are derived on the server from the caller's permissions, the organisation's flags and its granted entitlements. Absent flag means OFF.
 * Nothing here returns patient data: work orders are listed by id, state, due date and vendor kind only.
 */
export interface MobileModule { key: string; permission: string; /** sub-feature flag and entitlement that must also be on (lab work orders) */ flag?: string; screens: string[] }
export const MOBILE_MODULES: readonly MobileModule[] = [
  { key: "dental.schedule", permission: "dental.view", screens: ["/dental/schedule"] },
  { key: "dental.patients", permission: "dental.view", screens: ["/dental/patients", "/dental/patient"] },
  { key: "dental.recalls", permission: "dental.front_desk", screens: ["/dental/recalls"] },
  { key: "dental.sterilization", permission: "dental.sterilization.manage", screens: ["/dental/sterilization"] },
  { key: "dental.workorders", permission: "dental.lab.manage", flag: "dental.lab_work_orders", screens: ["/dental/workorders"] },
];

export const DEV_ROLES: Record<string, { permissions: string[]; label: string }> = {
  dentist: { permissions: ["dental.view", "dental.chart", "dental.sign", "dental.plan", "dental.treat", "dental.imaging.request", "dental.billing.view", "dental.prescribe", "dental.front_desk"], label: "Dentist" },
  hygienist: { permissions: ["dental.view", "dental.chart"], label: "Hygienist" },
  assistant: { permissions: ["dental.view", "dental.assist", "dental.sterilization.manage", "dental.lab.manage"], label: "Dental assistant" },
  admin: { permissions: ["dental.view", "dental.admin", "dental.billing.view"], label: "Administrator" },
  frontdesk: { permissions: ["dental.view", "dental.front_desk", "dental.plan"], label: "Front desk" },
  billing: { permissions: ["dental.view", "dental.billing.view", "dental.billing.manage"], label: "Billing" },
  counsel: { permissions: ["dental.view", "dental.consent.manage"], label: "Legal reviewer" },
};

export function mobileApi(d: Deps) {
  const { db } = d;
  async function bootstrap(p: Principal) {
    if (!p.permissions.includes("dental.view")) throw new DomainError("FORBIDDEN", "missing dental.view");
    return db.tenant(p.orgId, async (c) => {
      const org = (await c.query("select id, name from organizations where id=$1", [p.orgId])).rows[0];
      if (!org) throw new DomainError("NOT_FOUND", "organization");
      const flagKeys: string[] = [...effectiveFlags((await c.query("select key, enabled, gate_evidence from flag_state where org_id=$1", [p.orgId])).rows)];
      const ents: string[] = (await c.query("select key from entitlements where org_id=$1 and granted", [p.orgId])).rows.map((r) => r.key);
      const flags = Object.fromEntries(flagKeys.map((k) => [k, true]));
      const master = flagKeys.includes("dental.enabled") && ents.includes("dental.access");
      // Staff app screens need the app flag (on by default for an entitled clinic) and the permission; lab work orders also need their own flag and add-on.
      const appOn = master && flagKeys.includes("dental.staff_app");
      const modules = MOBILE_MODULES.map((m) => ({ key: m.key, enabled: appOn && p.permissions.includes(m.permission) && (!m.flag || (flagKeys.includes(m.flag) && ents.includes(m.flag))), screens: [...m.screens] }));
      const role = Object.entries(DEV_ROLES).find(([, v]) => v.permissions.every((x) => p.permissions.includes(x)) && p.permissions.length === v.permissions.length)?.[0] ?? "STAFF";
      return {
        apiVersion: 1, product: "dental", serverTime: d.now(),
        user: { id: p.userId, name: p.userId, email: "", role: role.toUpperCase(), roles: [role.toUpperCase()], isOwner: p.permissions.includes("dental.admin") },
        org: { id: org.id, name: org.name, plan: "PRO" },
        entitlement: { key: "mobile_staff_app", enabled: master, requiredPlan: "PRO", reason: master ? null : "FLAG_OFF" },
        safetyAlertsOnly: false, modules, upgrade: null, permissions: p.permissions, flags, entitlements: ents, device: null,
      };
    });
  }
  async function devOrgs() { return db.system((c) => c.query("select id, name from organizations order by name limit 50").then((r) => r.rows.map((x: any) => ({ slug: x.id, name: x.name })))); }
  async function devLogin(orgId: string, role: string) {
    const r = DEV_ROLES[role]; if (!r) throw new DomainError("DEV_ROLE_UNKNOWN", "unknown role");
    const exists = await db.system((c) => c.query("select 1 from organizations where id=$1", [orgId]).then((x: any) => x.rowCount));
    if (!exists) throw new DomainError("NOT_FOUND", "organization");
    return { token: d.tokens.sign({ userId: `dev-${role}`, orgId, role: "STAFF", permissions: r.permissions, ...(role === "dentist" ? { credentialStatus: "VERIFIED" as const } : {}) }, 8 * 3600) };
  }
  /** Compact list for the phone: no patient reference, no free text. Needs dental.lab.manage; the lab flag gates writes elsewhere and never hides data. */
  async function workOrders(p: Principal) {
    if (!p.permissions.includes("dental.view") || !p.permissions.includes("dental.lab.manage")) throw new DomainError("FORBIDDEN", "missing dental.lab.manage");
    return db.tenant(p.orgId, async (c) => (await c.query("select work_order from work_orders where org_id=$1 order by created_at desc limit 100", [p.orgId])).rows.map((r) => {
      const w = r.work_order; const o = workOrderOverview(w, d.now());
      return { id: o.id, state: o.state, overdue: o.overdue, remakes: o.remakes, vendorKind: w.vendor?.kind ?? "EXTERNAL", dueAt: w.dueAt, items: Array.isArray(w.items) ? w.items.length : 0 };
    }));
  }
  return { mobileWorkOrders: workOrders, mobileBootstrap: bootstrap, mobileDevOrgs: devOrgs, mobileDevLogin: devLogin };
}
