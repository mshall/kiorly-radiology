import { randomUUID } from "node:crypto";
import { DomainError as VfError, choiceTicket, normalizePhone, orgsForProduct, passportSignIn, pickStaffLink, type StaffLinkRow } from "@kiorly/vertical-framework";
import { DomainError } from "@kiorly/radiology-domain";
import type { Db } from "./db.ts";
import type { Principal, TokenService } from "./auth.ts";
import { DEV_ROLES } from "./mobile.ts";

/**
 * Kiorly Radiology staff sign-in through Kiorex Passport (4 Dec 2026), the same pattern as Kiorly Dental and Lab: Passport proves who the person is
 * (OIDC code + PKCE, exchanged and verified here); the centre decides access through staff_links (invite by phone and role, first sign-in binds the
 * Passport subject, revoke ends it). Configuration: RM_PASSPORT_ISSUER (shared with the partner API trust) + optional RM_PASSPORT_WEB_CLIENT_ID; the
 * JWKS comes from discovery (RM_PASSPORT_JWKS_URL overrides). Without an issuer the sign-in page shows Passport as unavailable.
 * Fail-safe: the session carries NO verified credential, so a radiologist signed in this way cannot sign reports until credential verification is wired.
 */
export const STAFF_ROLES = ["reception", "technician", "radiologist", "admin"] as const;
const SESSION_SECONDS = 3600; // 1 h, as Kiorly Lab: a revoked person keeps a session at most this long (product tokens are not looked up per request)
class DetailError extends DomainError { readonly details: Record<string, unknown>; constructor(code: string, message: string, details: Record<string, unknown>) { super(code, message); this.details = details; } }
const conv = (e: unknown): never => { if (e instanceof VfError) throw new DomainError(e.code, e.message); throw e; };

export function staffSignIn(db: Db, tokens: TokenService, env: NodeJS.ProcessEnv = process.env, o: { fetch?: typeof fetch } = {}) {
  const issuer = env.RM_PASSPORT_ISSUER?.trim().replace(/\/+$/, "");
  const pp = passportSignIn(issuer ? { issuer, clientId: env.RM_PASSPORT_WEB_CLIENT_ID?.trim() || "kiorly-radiology-web", ...(env.RM_PASSPORT_JWKS_URL ? { jwksUrl: env.RM_PASSPORT_JWKS_URL } : {}) } : null, o);
  const tickets = choiceTicket(env.RM_TOKEN_SECRET);
  const admin = (p: Principal) => { if (!p.permissions.includes("radiology.admin")) throw new DomainError("FORBIDDEN", "missing radiology.admin"); };
  const present = (r: any) => ({ id: r.id, role: r.role, phone: r.phone, displayName: r.display_name, status: r.status, linked: !!r.passport_sub, createdAt: r.created_at, linkedAt: r.linked_at, lastSignInAt: r.last_sign_in_at });

  async function config(devLogin: boolean) { return { passport: await pp.publicConfig(), devLogin }; }

  async function signIn(b: { code?: string; codeVerifier?: string; redirectUri?: string; nonce?: string; orgId?: string; ticket?: string }) {
    const id = b.ticket && b.orgId ? (() => { try { return tickets.read(String(b.ticket)); } catch (e) { return conv(e); } })() : await pp.exchange({ code: String(b.code ?? ""), codeVerifier: String(b.codeVerifier ?? ""), redirectUri: String(b.redirectUri ?? ""), ...(b.nonce ? { nonce: String(b.nonce) } : {}) }).catch(conv);
    return db.system(async (c) => {
      const rows = (await c.query("select org_id, id, role, status, passport_sub, phone, display_name from staff_links where status <> 'REVOKED' and (passport_sub = $1 or (status = 'INVITED' and phone = $2))", [id.sub, id.phone ?? "-"])).rows as (StaffLinkRow & { id: string })[];
      const pick = pickStaffLink(rows, id, b.orgId ? String(b.orgId) : undefined);
      if (!pick) throw new DomainError("NOT_STAFF", "This Kiorex Passport is not invited to any imaging centre. Ask your centre administrator to invite your phone number.");
      if ("choose" in pick) { const orgs = (await c.query("select id, name from organizations where id = any($1) order by name", [pick.choose])).rows; throw new DetailError("ORG_CHOICE_REQUIRED", "Choose the imaging centre to sign in to", { orgs, ticket: tickets.issue(id) }); }
      const l = pick.link as StaffLinkRow & { id: string };
      if (pick.bind) await c.query("update staff_links set passport_sub = $3, status = 'ACTIVE', linked_at = now(), display_name = coalesce(display_name, $4) where org_id = $1 and id = $2 and status = 'INVITED'", [l.org_id, l.id, id.sub, id.name]);
      await c.query("update staff_links set last_sign_in_at = now() where org_id = $1 and id = $2", [l.org_id, l.id]);
      const role = DEV_ROLES[l.role]; if (!role) throw new DomainError("FORBIDDEN", "unknown staff role");
      const org = (await c.query("select name from organizations where id = $1", [l.org_id])).rows[0];
      return { token: tokens.sign({ userId: `pp:${id.sub}`, orgId: l.org_id, role: "STAFF", permissions: role.permissions, departmentIds: "*", ...(role.clinicalRole ? { clinicalRole: role.clinicalRole } : {}) } as Principal, SESSION_SECONDS), orgId: l.org_id, orgName: org?.name ?? l.org_id, role: l.role, displayName: l.display_name ?? id.name, expiresIn: SESSION_SECONDS,
        /** The person's Passport organisations of product radiology (claim kx_orgs, scope kx_org): hints shown to the person, never access (the staff link decided above). */
        passportOrgs: orgsForProduct(id, "radiology").map((o) => ({ orgId: o.orgId, roleHint: o.roleHint })) };
    });
  }

  async function list(p: Principal) { admin(p); return db.tenant(p.orgId, async (c) => ({ staff: (await c.query("select * from staff_links where org_id = $1 and status <> 'REVOKED' order by created_at desc limit 500", [p.orgId])).rows.map(present) })); }
  async function invite(p: Principal, b: { phone?: string; role?: string; displayName?: string }) {
    admin(p);
    const phone = normalizePhone(b.phone); if (!phone) throw new DomainError("INVALID_INPUT", "Enter a valid mobile number");
    if (!(STAFF_ROLES as readonly string[]).includes(String(b.role))) throw new DomainError("INVALID_INPUT", "Choose a role");
    const name = b.displayName ? String(b.displayName).trim().slice(0, 120) || null : null;
    return db.tenant(p.orgId, async (c) => present((await c.query("insert into staff_links (org_id, id, role, phone, display_name, status, invited_by) values ($1, $2, $3, $4, $5, 'INVITED', $6) returning *", [p.orgId, `stf_${randomUUID().slice(0, 12)}`, b.role, phone, name, p.userId])).rows[0]));
  }
  async function revoke(p: Principal, id: string) {
    admin(p);
    return db.tenant(p.orgId, async (c) => {
      const cur = (await c.query("select passport_sub from staff_links where org_id = $1 and id = $2 and status <> 'REVOKED'", [p.orgId, id])).rows[0];
      if (!cur) throw new DomainError("NOT_FOUND", "staff member");
      if (cur.passport_sub && p.userId === `pp:${cur.passport_sub}`) throw new DomainError("INVALID_INPUT", "You cannot remove your own access");
      return present((await c.query("update staff_links set status = 'REVOKED', revoked_at = now() where org_id = $1 and id = $2 returning *", [p.orgId, id])).rows[0]);
    });
  }
  return { config, signIn, list, invite, revoke };
}
export type StaffSignIn = ReturnType<typeof staffSignIn>;
