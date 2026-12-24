import { createPublicKey, verify as verifySig } from "node:crypto";
import type { webcrypto } from "node:crypto";
type JsonWebKey = webcrypto.JsonWebKey;
import { DomainError } from "@kiorly/radiology-domain";

/**
 * G-XP-01 decision 2b-A: the only credential the partner API accepts is a Kiorly Passport client-credentials access token: an RS256 JWT signed by a key in
 * the Passport JWKS, with iss = the configured issuer, aud containing the configured audience, a client-credentials grant marker, an allow-listed client and
 * the scope the operation needs. Anything else, including a missing configuration, fails closed. No dependency: node:crypto verifies the signature.
 */
export interface PassportTrust { issuer: string; audience: string; jwksUrl: string; allowedClients: string[] }
export interface ServiceCaller { clientId: string; scopes: string[] }
const b64 = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
const fail = (why: string) => new DomainError("UNAUTHENTICATED", `service token rejected: ${why}`);

export function passportVerifier(t: PassportTrust | null, o: { fetch?: typeof fetch; now?: () => number; cacheMs?: number } = {}) {
  let keys: { at: number; byKid: Map<string, JsonWebKey> } | null = null;
  const f = o.fetch ?? fetch; const now = o.now ?? (() => Date.now());
  async function jwks(force = false): Promise<Map<string, JsonWebKey>> {
    if (!t) throw new DomainError("PARTNER_API_NOT_CONFIGURED", "the Passport issuer, audience and JWKS are not configured");
    if (keys && !force && now() - keys.at < (o.cacheMs ?? 600_000)) return keys.byKid;
    const res = await f(t.jwksUrl, { signal: AbortSignal.timeout(5000) }).catch(() => null);
    if (!res || !res.ok) throw new DomainError("PARTNER_API_NOT_CONFIGURED", "the Passport JWKS is unreachable"); // fail closed
    const body = (await res.json()) as { keys?: (JsonWebKey & { kid?: string })[] };
    keys = { at: now(), byKid: new Map((body.keys ?? []).filter((k) => k.kty === "RSA" && k.kid).map((k) => [k.kid!, k])) };
    return keys.byKid;
  }
  /** Verifies the bearer token and returns the calling client, or throws UNAUTHENTICATED / FORBIDDEN_SCOPE / PARTNER_API_NOT_CONFIGURED. */
  return async function verify(authorization: string | undefined, scope: string): Promise<ServiceCaller> {
    if (!t) throw new DomainError("PARTNER_API_NOT_CONFIGURED", "the Passport issuer, audience and JWKS are not configured");
    const token = authorization?.match(/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/)?.[1];
    if (!token) throw fail("missing bearer token");
    const [h, p, s] = token.split(".") as [string, string, string];
    let header: { alg?: string; kid?: string }, claims: Record<string, unknown>;
    try { header = JSON.parse(b64(h).toString()); claims = JSON.parse(b64(p).toString()); } catch { throw fail("malformed"); }
    if (header.alg !== "RS256" || !header.kid) throw fail("algorithm");
    let jwk = (await jwks()).get(header.kid); if (!jwk) jwk = (await jwks(true)).get(header.kid); // key rotation: refetch once
    if (!jwk) throw fail("unknown key");
    if (!verifySig("RSA-SHA256", Buffer.from(`${h}.${p}`), createPublicKey({ key: jwk, format: "jwk" }), b64(s))) throw fail("signature");
    const sec = Math.floor(now() / 1000);
    if (claims.iss !== t.issuer) throw fail("issuer");
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud]; if (!aud.includes(t.audience)) throw fail("audience");
    if (typeof claims.exp !== "number" || claims.exp + 60 < sec) throw fail("expired");
    if (typeof claims.nbf === "number" && claims.nbf - 60 > sec) throw fail("not yet valid");
    if (![claims.gty, claims.grant_type, claims.token_use].includes("client_credentials")) throw fail("not a client-credentials token");
    const clientId = String(claims.client_id ?? claims.azp ?? "");
    if (!clientId || !t.allowedClients.includes(clientId)) throw fail("client not allowed");
    const scopes = typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : [];
    if (!scopes.includes(scope)) throw new DomainError("FORBIDDEN_SCOPE", `the token lacks ${scope}`);
    return { clientId, scopes };
  };
}
