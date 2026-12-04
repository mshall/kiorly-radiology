import { DomainError as VfError, staffAccess } from "@kiorly/vertical-framework";
import { DomainError } from "@kiorly/radiology-domain";
import type { Db, Tx } from "./db.ts";
import type { Principal, TokenService } from "./auth.ts";
import { DEV_ROLES } from "./mobile.ts";

/**
 * Kiorly Radiology staff sign-in through Kiorex Passport: since KVF 1.4 (S24 merge) the flow is the shared KVF `staffAccess`, the same one Kiorly Dental uses.
 * Passport proves who the person is (web client kiorly-radiology-web, or the shared staff-app client with its nonce); the centre decides access through
 * staff_links (invite by phone and role, first sign-in binds the Passport subject, revoke ends it). Configuration: RM_PASSPORT_ISSUER (shared with the
 * partner API trust), optional RM_PASSPORT_WEB_CLIENT_ID, RM_PASSPORT_JWKS_URL and RM_PASSPORT_MOBILE_CLIENT_ID (default "kiorly", "none" turns it off).
 * The session carries NO credential: report signing is decided by the centre's credential register (S12, credentials.ts), never by the token.
 */
export const STAFF_ROLES = ["reception", "technician", "radiologist", "admin"] as const;
class DetailError extends DomainError { readonly details: Record<string, unknown>; constructor(code: string, message: string, details: Record<string, unknown>) { super(code, message); this.details = details; } }
/** KVF errors become this API's DomainError (the HTTP layer maps its codes), keeping details such as the organisation choice. */
const conv = (e: unknown): never => { if (e instanceof VfError) throw e.details ? new DetailError(e.code, e.message, e.details) : new DomainError(e.code, e.message); throw e; };
const wrap = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => (...a: A): Promise<R> => f(...a).catch(conv);

export function staffSignIn(db: Db, tokens: TokenService, env: NodeJS.ProcessEnv = process.env, o: { fetch?: typeof fetch } = {}) {
  const a = staffAccess<Principal, Tx>(db, {
    product: "radiology", issuer: env.RM_PASSPORT_ISSUER, webClientId: env.RM_PASSPORT_WEB_CLIENT_ID?.trim() || "kiorly-radiology-web", ...(env.RM_PASSPORT_JWKS_URL ? { jwksUrl: env.RM_PASSPORT_JWKS_URL } : {}),
    mobileClientId: env.RM_PASSPORT_MOBILE_CLIENT_ID ?? "kiorly", tokenSecret: env.RM_TOKEN_SECRET, roles: STAFF_ROLES, adminPermission: "radiology.admin",
    badInputCode: "INVALID_INPUT", placeNoun: "imaging centre", who: (p) => p,
    session: (l, seconds) => { const role = DEV_ROLES[l.role]!; return tokens.sign({ userId: l.userId, orgId: l.orgId, role: "STAFF", permissions: role.permissions, departmentIds: "*", ...(role.clinicalRole ? { clinicalRole: role.clinicalRole } : {}) } as Principal, seconds); },
  }, o);
  return { config: (devLogin: boolean) => a.config(devLogin), signIn: wrap(a.signIn), list: wrap(a.list), invite: wrap(a.invite), revoke: wrap(a.revoke) };
}
export type StaffSignIn = ReturnType<typeof staffSignIn>;
