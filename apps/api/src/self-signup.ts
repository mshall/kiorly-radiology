import { randomBytes } from "node:crypto";
import { normalizePhone } from "@kiorly/vertical-framework";
import { DomainError } from "@kiorly/radiology-domain";
import type { Principal } from "./auth.ts";
import { audit } from "./db.ts";
import type { Db } from "./db.ts";

/**
 * GA self-serve sign-up (4 Dec 2026, founder: "available like the other verticals"): a new imaging centre creates its own organisation without a Kiorly
 * administrator, on Lite (the commerce-kernel subscription; a paid plan is activated later from the Subscription screen once a price exists).
 *  - The same onboarding as the Kiorly administrator's (organisation, branch, department, a service and a machine per chosen modality, built-in templates).
 *  - The owner is invited as the centre's administrator by phone: the first Kiorly Passport sign-in with that verified number binds the account (KVF
 *    staffAccess). Nothing is granted to an unverified caller: the sign-up itself gives no session.
 *  - No launch-locked flag is switched on; the base product and its modules are ON by default (GA manifest).
 *  - RM_SELF_SIGNUP=off closes it; the HTTP route is rate limited per address.
 */
export const SIGNUP_MODALITIES = ["XRAY", "US", "CT", "MRI", "MAMMO", "DEXA"] as const;
type Onboard = (p: Principal, i: { id: string; name: string; orgCode: string; structure: "INDEPENDENT_ORGANIZATION"; kiorex: "DISCONNECTED"; country: string; branchName?: string; modalities: (typeof SIGNUP_MODALITIES)[number][] }) => Promise<{ organizationId: string; branchId: string }>;

export function selfSignupApi(d: { db: Db; selfSignup?: boolean }, onboard: Onboard) {
  const { db } = d;
  const SYSTEM: Principal = { userId: "system:self-signup", orgId: "-", role: "KIORLY_ADMIN", permissions: [], departmentIds: "*" };
  const str = (v: unknown, min: number, max: number, what: string) => { const s = typeof v === "string" ? v.trim() : ""; if (s.length < min || s.length > max) throw new DomainError("INVALID_INPUT", `${what} is ${min} to ${max} characters`); return s; };

  async function signupCentre(b: { centreName?: unknown; ownerName?: unknown; ownerPhone?: unknown; branchName?: unknown; modalities?: unknown }) {
    if (d.selfSignup === false) throw new DomainError("FEATURE_DISABLED", "self-service sign-up is closed on this server");
    const name = str(b.centreName, 2, 120, "the centre name"); const ownerName = str(b.ownerName, 2, 120, "the owner's name");
    const phone = normalizePhone(typeof b.ownerPhone === "string" ? b.ownerPhone : null); if (!phone) throw new DomainError("INVALID_INPUT", "enter the owner's mobile number in international format, e.g. +201000000000");
    const branchName = b.branchName === undefined || b.branchName === "" ? undefined : str(b.branchName, 2, 120, "the branch name");
    const mods = Array.isArray(b.modalities) && b.modalities.length ? b.modalities : ["XRAY"];
    if (mods.length > SIGNUP_MODALITIES.length || mods.some((m) => !(SIGNUP_MODALITIES as readonly unknown[]).includes(m))) throw new DomainError("INVALID_INPUT", `modalities are some of ${SIGNUP_MODALITIES.join(", ")}`);
    const modalities = [...new Set(mods)] as (typeof SIGNUP_MODALITIES)[number][];
    // a phone already invited or bound somewhere may still open a second centre (chains), but never twice in a row by accident: refuse an identical name for the same phone
    const dup = (await db.system((c) => c.query("select 1 from staff_links s join organizations o on o.id=s.org_id where s.phone=$1 and s.role='admin' and lower(o.name)=lower($2) and s.status <> 'REVOKED' limit 1", [phone, name]))).rowCount;
    if (dup) throw new DomainError("DUPLICATE", "this owner already has a centre with this name");
    const id = `rad_${randomBytes(6).toString("hex")}`;
    let orgCode = "";
    for (let i = 0; i < 8 && !orgCode; i++) { const c = randomBytes(4).toString("hex").toUpperCase().slice(0, 6); if (!(await db.system((x) => x.query("select 1 from organizations where org_code=$1", [c]))).rowCount) orgCode = c; }
    if (!orgCode) throw new DomainError("CONFLICT_RETRY", "try again");
    const r = await onboard(SYSTEM, { id, name, orgCode, structure: "INDEPENDENT_ORGANIZATION", kiorex: "DISCONNECTED", country: "EG", ...(branchName ? { branchName } : {}), modalities });
    await db.tenant(id, async (c) => {
      await c.query("insert into staff_links (org_id, id, role, phone, display_name, status, invited_by) values ($1, $2, 'admin', $3, $4, 'INVITED', $5)", [id, `stf_${randomBytes(6).toString("hex")}`, phone, ownerName, SYSTEM.userId]);
      await audit(c, id, SYSTEM.userId, "ORG_SELF_SIGNUP", "organization", id, { modalities, edition: "LITE" }); // no name or phone in the audit detail
    });
    return { organizationId: r.organizationId, orgCode, branchId: r.branchId, edition: "LITE", ownerInvited: true, next: "SIGN_IN_WITH_PASSPORT" };
  }
  return { signupCentre };
}
