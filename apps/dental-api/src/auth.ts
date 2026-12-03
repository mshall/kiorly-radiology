import { createHmac, timingSafeEqual } from "node:crypto";
import { DomainError } from "@kiorly/vertical-framework";

export type Role = "STAFF" | "SERVICE" | "PATIENT" | "KIORLY_ADMIN";
export interface Principal {
  userId: string; orgId: string; role: Role; permissions: string[];
  /** Identity claims come from the identity engine (Kiorex Passport), never from request bodies. */
  credentialStatus?: "VERIFIED" | "UNVERIFIED" | "EXPIRED" | "SUSPENDED";
  /** PATIENT tokens only: the practice's patient reference this token speaks for (set by the identity engine, never by a request body). A patient token reaches only /v1/me/ routes. */
  patientRef?: string;
}
const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** Short-lived HMAC dev token. Production uses Kiorex Passport OIDC tokens behind the same `Principal` shape. */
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
    let claims: Principal & { exp: number };
    try { claims = JSON.parse(Buffer.from(body, "base64url").toString()); } catch { throw new DomainError("UNAUTHENTICATED", "malformed token"); }
    if (!claims.userId || !claims.orgId || !(claims.exp * 1000 > nowMs)) throw new DomainError("UNAUTHENTICATED", "token expired or incomplete");
    return claims;
  }
}
