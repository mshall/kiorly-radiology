/**
 * S24 merge (M1, staff sign-in): the staff-link access flow that Dental and Radiology `staff-signin.ts` each carried, on top of `passportSignIn`.
 * Passport proves who the person is (web client code, or the shared staff-app client's code or ID token with its nonce); the organisation decides access
 * through staff_links (invite by phone and role, first sign-in with that VERIFIED phone binds the Passport subject, revoke ends it). Several
 * organisations: ORG_CHOICE_REQUIRED with a signed 5-minute ticket in `details`. Passport organisation memberships (kx_orgs) come back as hints only.
 * Storage is structural (a db with tenant(org, fn) and system(fn)); the session token, the role-to-permission map and the error wording are the product's.
 * Table contract: staff_links(org_id, id, role, phone, display_name, status INVITED|ACTIVE|REVOKED, passport_sub, invited_by, created_at, linked_at,
 * last_sign_in_at, revoked_at) and organizations(id, name).
 */
import { randomUUID } from "node:crypto";
import { DomainError } from "./errors.ts";
import type { SqlClient, SqlDb } from "./inbox-store.ts";
import { choiceTicket, normalizePhone, orgsForProduct, passportSignIn, pickStaffLink, type PassportIdentity, type StaffLinkRow } from "./passport-signin.ts";

export interface StaffAccessConfig<P> {
  /** "dental" | "radiology" ...: the product type of the Passport organisation hints. */ product: string;
  issuer?: string; webClientId: string; jwksUrl?: string;
  /** The shared staff-app client (e.g. "kiorly"); null or "none" turns staff-app sign-in off. */ mobileClientId?: string | null;
  /** Product token secret (the choice ticket key derives from it). */ tokenSecret?: string;
  roles: readonly string[];
  /** Passport's shared role words -> this product's roles (hints only). */ passportRoleMap?: Readonly<Record<string, string>>;
  /** Permission an administrator needs to list, invite and revoke. */ adminPermission: string;
  /** Builds the session token for a signed-in staff link (returns the token; the product decides its claims). */
  session(link: { orgId: string; role: string; userId: string }, seconds: number): string;
  /** Code used for bad input ("INVALID_INPUT" in Radiology, "BAD_REQUEST" in Dental). */ badInputCode?: string;
  /** Wording: who invites ("imaging centre", "practice"). */ placeNoun?: string;
  sessionSeconds?: number;
  /** Who the caller is: the principal's organisation, user id and permissions. */
  who(p: P): { orgId: string; userId: string; permissions: readonly string[] };
}
export interface SignInBody { code?: string; codeVerifier?: string; redirectUri?: string; nonce?: string; orgId?: string; ticket?: string; client?: string; idToken?: string }

export function staffAccess<P, Tx extends SqlClient>(db: SqlDb<Tx>, cfg: StaffAccessConfig<P>, o: { fetch?: typeof fetch; now?: () => number } = {}) {
  const BAD = cfg.badInputCode ?? "INVALID_INPUT", place = cfg.placeNoun ?? "organisation", SESSION = cfg.sessionSeconds ?? 3600;
  const issuer = cfg.issuer?.trim().replace(/\/+$/, "");
  const jwks = cfg.jwksUrl ? { jwksUrl: cfg.jwksUrl } : {};
  const web = passportSignIn(issuer ? { issuer, clientId: cfg.webClientId, ...jwks } : null, o);
  const mobileId = cfg.mobileClientId?.trim();
  const mobile = issuer && mobileId && mobileId !== "none" ? passportSignIn({ issuer, clientId: mobileId, ...jwks }, o) : null;
  const tickets = choiceTicket(cfg.tokenSecret, o.now ? { now: o.now } : {});
  const admin = (p: P) => { const w = cfg.who(p); if (!w.permissions.includes(cfg.adminPermission)) throw new DomainError("FORBIDDEN", `missing ${cfg.adminPermission}`); return w; };
  const present = (r: Record<string, any>) => ({ id: r.id, role: r.role, phone: r.phone, displayName: r.display_name, status: r.status, linked: !!r.passport_sub, createdAt: r.created_at, linkedAt: r.linked_at, lastSignInAt: r.last_sign_in_at });

  async function config(devLogin: boolean) { const passport = await web.publicConfig(); return { passport, ...(passport.enabled && mobile ? { mobileClientId: mobileId } : {}), devLogin }; }
  async function identify(b: SignInBody): Promise<PassportIdentity> {
    const code = () => ({ code: String(b.code ?? ""), codeVerifier: String(b.codeVerifier ?? ""), redirectUri: String(b.redirectUri ?? ""), ...(b.nonce ? { nonce: String(b.nonce) } : {}) });
    if (b.client === undefined || b.client === "web") return web.exchange(code());
    if (b.client !== "mobile") throw new DomainError(BAD, "client must be web or mobile");
    if (!mobile) throw new DomainError(BAD, "staff app sign-in is not enabled here");
    if (b.idToken === undefined) return mobile.exchange(code());
    if (typeof b.nonce !== "string" || b.nonce.length < 8) throw new DomainError(BAD, "an ID token from the staff app must come with the nonce the app sent (8 characters or more)");
    return mobile.verifyIdToken(String(b.idToken), b.nonce);
  }
  async function signIn(b: SignInBody) {
    const id = b.ticket && b.orgId ? tickets.read(String(b.ticket)) : await identify(b);
    return db.system(async (c) => {
      const rows = (await c.query("select org_id, id, role, status, passport_sub, phone, display_name from staff_links where status <> 'REVOKED' and (passport_sub = $1 or (status = 'INVITED' and phone = $2))", [id.sub, id.phone ?? "-"])).rows as (StaffLinkRow & { id: string })[];
      const pick = pickStaffLink(rows, id, b.orgId ? String(b.orgId) : undefined);
      if (!pick) throw new DomainError("NOT_STAFF", `This Kiorex Passport is not invited to any ${place}. Ask your ${place} administrator to invite your phone number.`);
      if ("choose" in pick) { const orgs = (await c.query("select id, name from organizations where id = any($1) order by name", [pick.choose])).rows; throw new DomainError("ORG_CHOICE_REQUIRED", `Choose the ${place} to sign in to`, { orgs, ticket: tickets.issue(id) }); }
      const l = pick.link as StaffLinkRow & { id: string };
      if (pick.bind) await c.query("update staff_links set passport_sub = $3, status = 'ACTIVE', linked_at = now(), display_name = coalesce(display_name, $4) where org_id = $1 and id = $2 and status = 'INVITED'", [l.org_id, l.id, id.sub, id.name]);
      await c.query("update staff_links set last_sign_in_at = now() where org_id = $1 and id = $2", [l.org_id, l.id]);
      if (!cfg.roles.includes(l.role)) throw new DomainError("FORBIDDEN", "unknown staff role");
      const org = (await c.query("select name from organizations where id = $1", [l.org_id])).rows[0];
      return { token: cfg.session({ orgId: l.org_id, role: l.role, userId: `pp:${id.sub}` }, SESSION), orgId: l.org_id, orgName: org?.name ?? l.org_id, role: l.role, displayName: l.display_name ?? id.name, expiresIn: SESSION,
        passportOrgs: orgsForProduct(id, cfg.product).map((x) => ({ orgId: x.orgId, roleHint: cfg.passportRoleMap?.[x.roleHint] ?? x.roleHint })) };
    });
  }
  async function list(p: P) { const w = admin(p); return db.tenant(w.orgId, async (c) => ({ staff: (await c.query("select * from staff_links where org_id = $1 and status <> 'REVOKED' order by created_at desc limit 500", [w.orgId])).rows.map(present) })); }
  async function invite(p: P, b: { phone?: string; role?: string; displayName?: string }) {
    const w = admin(p);
    const phone = normalizePhone(b.phone); if (!phone) throw new DomainError(BAD, "Enter a valid mobile number");
    if (!cfg.roles.includes(String(b.role))) throw new DomainError(BAD, "Choose a role");
    const name = b.displayName ? String(b.displayName).trim().slice(0, 120) || null : null;
    return db.tenant(w.orgId, async (c) => present((await c.query("insert into staff_links (org_id, id, role, phone, display_name, status, invited_by) values ($1, $2, $3, $4, $5, 'INVITED', $6) returning *", [w.orgId, `stf_${randomUUID().slice(0, 12)}`, b.role, phone, name, w.userId])).rows[0]!));
  }
  async function revoke(p: P, id: string) {
    const w = admin(p);
    return db.tenant(w.orgId, async (c) => {
      const cur = (await c.query("select passport_sub from staff_links where org_id = $1 and id = $2 and status <> 'REVOKED'", [w.orgId, id])).rows[0];
      if (!cur) throw new DomainError("NOT_FOUND", "staff member");
      if (cur.passport_sub && w.userId === `pp:${cur.passport_sub}`) throw new DomainError(BAD, "You cannot remove your own access");
      return present((await c.query("update staff_links set status = 'REVOKED', revoked_at = now() where org_id = $1 and id = $2 returning *", [w.orgId, id])).rows[0]!);
    });
  }
  return { config, signIn, list, invite, revoke };
}
export type StaffAccess = ReturnType<typeof staffAccess>;
