import { createHmac, timingSafeEqual } from "node:crypto";
import { DomainError } from "@kiorly/radiology-domain";

export type Role = "STAFF" | "SERVICE" | "PATIENT" | "KIORLY_ADMIN" | "REFERRER";
export interface Principal {
  userId: string;
  orgId: string;
  role: Role;
  permissions: string[];
  /** "*" or the department ids this user works in (department-level access restriction). */
  departmentIds: string[] | "*";
  /** Clinical identity claims come from the identity engine, never from request bodies. */
  clinicalRole?: "RADIOLOGIST" | "SCREENING_CLINICIAN" | "RADIOGRAPHER" | "RECEPTIONIST";
  credentialStatus?: "VERIFIED" | "UNVERIFIED" | "EXPIRED" | "SUSPENDED";
  licenceExpiresAt?: string | null;
  qualifications?: string[];
  patientKey?: string;
  /** S21: a referring doctor's session (role REFERRER, no permissions): only their own consented referrals. */
  referrerRef?: string;
}
const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** Short-lived dev token (HS256-like). Production uses Kiorex Passport OIDC tokens behind the same `Principal` shape (FD pending: Passport client). */
export class TokenService {
  private readonly secret: string;
  constructor(secret: string | undefined) {
    if (!secret || secret.length < 32) throw new DomainError("TOKEN_SECRET_MISSING", "token secret must be at least 32 characters");
    this.secret = secret;
  }
  sign(p: Principal, ttlSeconds: number, nowMs = Date.now()): string {
    const body = b64(JSON.stringify({ ...p, exp: Math.floor(nowMs / 1000) + ttlSeconds }));
    return `${body}.${createHmac("sha256", this.secret).update(body).digest("base64url")}`;
  }
  verify(token: string | undefined, nowMs = Date.now()): Principal {
    if (!token) throw new DomainError("UNAUTHENTICATED", "missing token");
    const [body, mac] = token.split(".");
    if (!body || !mac) throw new DomainError("UNAUTHENTICATED", "malformed token");
    const exp = createHmac("sha256", this.secret).update(body).digest("base64url");
    if (exp.length !== mac.length || !timingSafeEqual(Buffer.from(exp), Buffer.from(mac))) throw new DomainError("UNAUTHENTICATED", "bad signature");
    const claims = JSON.parse(Buffer.from(body, "base64url").toString()) as Principal & { exp: number };
    if (claims.exp * 1000 <= nowMs) throw new DomainError("UNAUTHENTICATED", "token expired");
    return claims;
  }
}

export function requirePermission(p: Principal, permission: string, departmentId?: string): void {
  if (!p.permissions.includes(permission)) throw new DomainError("FORBIDDEN", `missing ${permission}`);
  if (departmentId && p.departmentIds !== "*" && !p.departmentIds.includes(departmentId)) throw new DomainError("DEPARTMENT_FORBIDDEN", "not assigned to this department");
}
export function requireRole(p: Principal, ...roles: Role[]): void { if (!roles.includes(p.role)) throw new DomainError("FORBIDDEN", `role ${p.role} not allowed`); }
