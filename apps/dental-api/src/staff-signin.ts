import { randomUUID } from "node:crypto";
import { DomainError, choiceTicket, normalizePhone, passportSignIn, pickStaffLink, type StaffLinkRow } from "@kiorly/vertical-framework";
import type { Db } from "./db.ts";
import type { Principal, TokenService } from "./auth.ts";
import { DEV_ROLES } from "./mobile.ts";
import { GateError } from "./core.ts";

/**
 * Kiorly Dental staff sign-in through Kiorex Passport (4 Dec 2026). Passport proves who the person is (OIDC code + PKCE, exchanged and verified here);
 * the practice decides access through staff_links (invite by phone and role, first sign-in binds the Passport subject, revoke ends it). The session is
 * the same short-lived product token the rest of the API already verifies. Configuration: KD_PASSPORT_ISSUER (+ optional KD_PASSPORT_WEB_CLIENT_ID,
 * KD_PASSPORT_JWKS_URL); without it the sign-in page shows Passport as unavailable and nothing here accepts a code.
 */
export const STAFF_ROLES = ["dentist", "hygienist", "assistant", "admin", "frontdesk", "billing"] as const;
const SESSION_SECONDS = 3600; // 1 h, as Kiorly Lab: a revoked person keeps a session at most this long (product tokens are not looked up per request)

export function staffSignIn(db: Db, tokens: TokenService, env: NodeJS.ProcessEnv = process.env, o: { fetch?: typeof fetch } = {}) {
  const issuer = env.KD_PASSPORT_ISSUER?.trim().replace(/\/+$/, "");
  const pp = passportSignIn(issuer ? { issuer, clientId: env.KD_PASSPORT_WEB_CLIENT_ID?.trim() || "kiorly-dental-web", ...(env.KD_PASSPORT_JWKS_URL ? { jwksUrl: env.KD_PASSPORT_JWKS_URL } : {}) } : null, o);
  const tickets = choiceTicket(env.KD_TOKEN_SECRET);
  const admin = (p: Principal) => { if (!p.permissions.includes("dental.admin")) throw new DomainError("FORBIDDEN", "missing dental.admin"); };
  const present = (r: any) => ({ id: r.id, role: r.role, phone: r.phone, displayName: r.display_name, status: r.status, linked: !!r.passport_sub, createdAt: r.created_at, linkedAt: r.linked_at, lastSignInAt: r.last_sign_in_at });

  async function config(devLogin: boolean) { return { passport: await pp.publicConfig(), devLogin }; }

  async function signIn(b: { code?: string; codeVerifier?: string; redirectUri?: string; nonce?: string; orgId?: string; ticket?: string }) {
    const id = b.ticket && b.orgId ? tickets.read(String(b.ticket)) : await pp.exchange({ code: String(b.code ?? ""), codeVerifier: String(b.codeVerifier ?? ""), redirectUri: String(b.redirectUri ?? ""), ...(b.nonce ? { nonce: String(b.nonce) } : {}) });
    return db.system(async (c) => {
      const rows = (await c.query("select org_id, id, role, status, passport_sub, phone, display_name from staff_links where status <> 'REVOKED' and (passport_sub = $1 or (status = 'INVITED' and phone = $2))", [id.sub, id.phone ?? "-"])).rows as (StaffLinkRow & { id: string })[];
      const pick = pickStaffLink(rows, id, b.orgId ? String(b.orgId) : undefined);
      if (!pick) throw new DomainError("NOT_STAFF", "This Kiorex Passport is not invited to any practice. Ask your practice administrator to invite your phone number.");
      if ("choose" in pick) { const orgs = (await c.query("select id, name from organizations where id = any($1) order by name", [pick.choose])).rows; throw new GateError("ORG_CHOICE_REQUIRED", "Choose the practice to sign in to", { orgs, ticket: tickets.issue(id) }); }
      const l = pick.link as StaffLinkRow & { id: string };
      if (pick.bind) await c.query("update staff_links set passport_sub = $3, status = 'ACTIVE', linked_at = now(), display_name = coalesce(display_name, $4) where org_id = $1 and id = $2 and status = 'INVITED'", [l.org_id, l.id, id.sub, id.name]);
      await c.query("update staff_links set last_sign_in_at = now() where org_id = $1 and id = $2", [l.org_id, l.id]);
      const role = DEV_ROLES[l.role]; if (!role) throw new DomainError("FORBIDDEN", "unknown staff role");
      const org = (await c.query("select name from organizations where id = $1", [l.org_id])).rows[0];
      return { token: tokens.sign({ userId: `pp:${id.sub}`, orgId: l.org_id, role: "STAFF", permissions: role.permissions }, SESSION_SECONDS), orgId: l.org_id, orgName: org?.name ?? l.org_id, role: l.role, displayName: l.display_name ?? id.name, expiresIn: SESSION_SECONDS };
    });
  }

  async function list(p: Principal) { admin(p); return db.tenant(p.orgId, async (c) => ({ staff: (await c.query("select * from staff_links where org_id = $1 and status <> 'REVOKED' order by created_at desc limit 500", [p.orgId])).rows.map(present) })); }
  async function invite(p: Principal, b: { phone?: string; role?: string; displayName?: string }) {
    admin(p);
    const phone = normalizePhone(b.phone); if (!phone) throw new DomainError("BAD_REQUEST", "Enter a valid mobile number");
    if (!(STAFF_ROLES as readonly string[]).includes(String(b.role))) throw new DomainError("BAD_REQUEST", "Choose a role");
    const name = b.displayName ? String(b.displayName).trim().slice(0, 120) || null : null;
    return db.tenant(p.orgId, async (c) => present((await c.query("insert into staff_links (org_id, id, role, phone, display_name, status, invited_by) values ($1, $2, $3, $4, $5, 'INVITED', $6) returning *", [p.orgId, `stf_${randomUUID().slice(0, 12)}`, b.role, phone, name, p.userId])).rows[0]));
  }
  async function revoke(p: Principal, id: string) {
    admin(p);
    return db.tenant(p.orgId, async (c) => {
      const cur = (await c.query("select passport_sub from staff_links where org_id = $1 and id = $2 and status <> 'REVOKED'", [p.orgId, id])).rows[0];
      if (!cur) throw new DomainError("NOT_FOUND", "staff member");
      if (cur.passport_sub && p.userId === `pp:${cur.passport_sub}`) throw new DomainError("BAD_REQUEST", "You cannot remove your own access");
      return present((await c.query("update staff_links set status = 'REVOKED', revoked_at = now() where org_id = $1 and id = $2 returning *", [p.orgId, id])).rows[0]);
    });
  }
  return { config, signIn, list, invite, revoke };
}
export type StaffSignIn = ReturnType<typeof staffSignIn>;
