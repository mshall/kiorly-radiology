import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify as verifySig } from "node:crypto";
import type { webcrypto } from "node:crypto";
type JsonWebKey = webcrypto.JsonWebKey;
import { DomainError } from "./errors.ts";

/**
 * Staff sign-in through Kiorly Passport for the Kiorly staff web apps (Radiology, Dental; 4 Dec 2026). The same pattern as Kiorly Lab and Pharmacy:
 * the browser runs the OIDC authorization-code flow with PKCE against Passport (public client, e.g. `kiorly-dental-web`), and the product API exchanges the
 * code server-side, verifies the ID token (RS256, Passport JWKS, issuer, audience = the web client, expiry, nonce) and then decides who the person is IN THE
 * PRODUCT: an active staff link for that Passport subject, or (first sign-in) an invitation for the same verified phone number. Passport proves identity;
 * the product grants access. No dependency: node:crypto verifies signatures. Fails closed on any missing configuration.
 */
export interface PassportSignInConfig { issuer: string; clientId: string; jwksUrl?: string }
export interface PassportIdentity { sub: string; phone: string | null; phoneVerified: boolean; name: string | null; email: string | null; orgs?: PassportOrgHint[] }
/** Passport organisation memberships (claim kx_orgs, scope kx_org, contracts 1.55.0): hints only, never access (ADR-013); `products` names the Kiorly product types. */
export interface PassportOrgHint { orgId: string; roleHint: string; products: string[] }
/** The Passport organisations of one product (for example "radiology"): who the person works for there, as Passport knows it. */
export const orgsForProduct = (id: PassportIdentity, product: string): PassportOrgHint[] => (id.orgs ?? []).filter((o) => o.products.includes(product));
const orgHints = (v: unknown): PassportOrgHint[] | undefined => Array.isArray(v)
  ? v.filter((o): o is { org_id: string; role_hint: string; products?: unknown } => !!o && typeof (o as { org_id?: unknown }).org_id === "string" && typeof (o as { role_hint?: unknown }).role_hint === "string")
      .map((o) => ({ orgId: o.org_id, roleHint: o.role_hint, products: Array.isArray(o.products) ? o.products.filter((x): x is string => typeof x === "string") : [] }))
  : undefined;
interface Discovery { authorization_endpoint: string; token_endpoint: string; jwks_uri?: string; end_session_endpoint?: string }

const b64 = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
const fail = (why: string) => new DomainError("UNAUTHENTICATED", `Passport sign-in rejected: ${why}`);

/** Egyptian and international phone numbers compared in one form: +<country><number>, digits only (Passport sends E.164). */
export function normalizePhone(v: string | null | undefined): string | null {
  if (!v) return null;
  let d = String(v).trim().replace(/[\s\-().]/g, "");
  if (d.startsWith("00")) d = `+${d.slice(2)}`;
  if (/^01[0125]\d{8}$/.test(d)) d = `+2${d}`; // a local Egyptian mobile typed by an admin
  if (!/^\+?\d{8,15}$/.test(d)) return null;
  return d.startsWith("+") ? d : `+${d}`;
}

/** PKCE S256 challenge of a verifier (exported for tests and for a server-side start if a product ever needs one). */
export const pkceChallenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

export function passportSignIn(cfg: PassportSignInConfig | null, o: { fetch?: typeof fetch; now?: () => number } = {}) {
  const f = o.fetch ?? fetch; const now = o.now ?? (() => Date.now());
  let disc: { at: number; doc: Discovery } | null = null;
  let keys: { at: number; byKid: Map<string, JsonWebKey> } | null = null;
  const need = () => { if (!cfg) throw new DomainError("PASSPORT_NOT_CONFIGURED", "Passport sign-in is not configured for this environment"); return cfg; };

  async function discovery(): Promise<Discovery> {
    const c = need();
    if (disc && now() - disc.at < 300_000) return disc.doc;
    const res = await f(`${c.issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(5000) }).catch(() => null);
    if (!res || !res.ok) throw new DomainError("PASSPORT_UNAVAILABLE", "Kiorly Passport could not be reached");
    const doc = (await res.json()) as Discovery;
    if (!doc.authorization_endpoint || !doc.token_endpoint) throw new DomainError("PASSPORT_UNAVAILABLE", "Kiorly Passport discovery is incomplete");
    disc = { at: now(), doc }; return doc;
  }
  async function jwks(force = false): Promise<Map<string, JsonWebKey>> {
    const c = need();
    if (keys && !force && now() - keys.at < 600_000) return keys.byKid;
    const url = c.jwksUrl ?? (await discovery()).jwks_uri ?? `${c.issuer}/jwks`;
    const res = await f(url, { signal: AbortSignal.timeout(5000) }).catch(() => null);
    if (!res || !res.ok) throw new DomainError("PASSPORT_UNAVAILABLE", "the Passport signing keys could not be read");
    const body = (await res.json()) as { keys?: (JsonWebKey & { kid?: string })[] };
    keys = { at: now(), byKid: new Map((body.keys ?? []).filter((k) => k.kty === "RSA" && k.kid).map((k) => [k.kid!, k])) };
    return keys.byKid;
  }

  /** What the sign-in page needs to start the flow. Never throws: an unconfigured or unreachable Passport is reported as unavailable. */
  async function publicConfig(): Promise<{ enabled: boolean; issuer?: string; clientId?: string; authorizationEndpoint?: string; reason?: string }> {
    if (!cfg) return { enabled: false, reason: "NOT_CONFIGURED" };
    try { const d = await discovery(); return { enabled: true, issuer: cfg.issuer, clientId: cfg.clientId, authorizationEndpoint: d.authorization_endpoint }; }
    catch { return { enabled: false, reason: "UNAVAILABLE" }; }
  }

  /** Verifies an ID token from Passport for this web client and returns the identity. */
  async function verifyIdToken(idToken: string, expectNonce?: string): Promise<PassportIdentity> {
    const c = need();
    const parts = idToken.split("."); if (parts.length !== 3) throw fail("malformed");
    const [h, p, s] = parts as [string, string, string];
    let header: { alg?: string; kid?: string }, claims: Record<string, unknown>;
    try { header = JSON.parse(b64(h).toString()); claims = JSON.parse(b64(p).toString()); } catch { throw fail("malformed"); }
    if (header.alg !== "RS256" || !header.kid) throw fail("algorithm");
    let jwk = (await jwks()).get(header.kid); if (!jwk) jwk = (await jwks(true)).get(header.kid);
    if (!jwk) throw fail("unknown key");
    if (!verifySig("RSA-SHA256", Buffer.from(`${h}.${p}`), createPublicKey({ key: jwk, format: "jwk" }), b64(s))) throw fail("signature");
    const sec = Math.floor(now() / 1000);
    if (claims.iss !== c.issuer) throw fail("issuer");
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud]; if (!aud.includes(c.clientId)) throw fail("audience");
    if (typeof claims.exp !== "number" || claims.exp + 60 < sec) throw fail("expired");
    if (typeof claims.iat === "number" && claims.iat - 300 > sec) throw fail("issued in the future");
    if (expectNonce !== undefined && claims.nonce !== expectNonce) throw fail("nonce");
    if (typeof claims.sub !== "string" || !claims.sub) throw fail("no subject");
    const phone = normalizePhone(typeof claims.phone_number === "string" ? claims.phone_number : null);
    const orgs = orgHints(claims.kx_orgs);
    return { sub: claims.sub, phone, phoneVerified: claims.phone_number_verified === true || claims.phone_number_verified === "true", name: typeof claims.name === "string" ? claims.name : null, email: typeof claims.email === "string" ? claims.email : null, ...(orgs ? { orgs } : {}) };
  }

  /** Exchanges the authorization code (public client, PKCE) and returns the verified identity. The redirect URI must be the one the browser used. */
  async function exchange(i: { code: string; codeVerifier: string; redirectUri: string; nonce?: string }): Promise<PassportIdentity> {
    const c = need();
    if (!/^[A-Za-z0-9._~-]{8,512}$/.test(i.code)) throw fail("bad code");
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(i.codeVerifier)) throw fail("bad code verifier");
    if (!/^https?:\/\/[^\s]+$/.test(i.redirectUri)) throw fail("bad redirect URI");
    const d = await discovery();
    const body = new URLSearchParams({ grant_type: "authorization_code", code: i.code, redirect_uri: i.redirectUri, client_id: c.clientId, code_verifier: i.codeVerifier });
    const res = await f(d.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body, signal: AbortSignal.timeout(8000) }).catch(() => null);
    if (!res) throw new DomainError("PASSPORT_UNAVAILABLE", "Kiorly Passport could not be reached");
    const tok = (await res.json().catch(() => ({}))) as { id_token?: string; error?: string };
    if (!res.ok || !tok.id_token) throw fail(tok.error ?? `token endpoint answered ${res.status}`);
    return verifyIdToken(tok.id_token, i.nonce);
  }
  return { publicConfig, exchange, verifyIdToken };
}

/** Product roles a staff link can carry; each product maps them to its own permissions. */
export interface StaffLinkRow { org_id: string; role: string; status: string; passport_sub: string | null; phone: string | null; display_name: string | null }
/**
 * Decides which staff link a verified Passport identity signs in as: an ACTIVE link for the subject first; otherwise an INVITED link for the same VERIFIED
 * phone (the caller then binds the subject to it). Nothing else signs in. Several organisations: the caller passes the one the person picked.
 */
export function pickStaffLink(rows: StaffLinkRow[], id: PassportIdentity, orgId?: string): { link: StaffLinkRow; bind: boolean } | { choose: string[] } | null {
  const scope = (r: StaffLinkRow) => !orgId || r.org_id === orgId;
  const active = rows.filter((r) => r.status === "ACTIVE" && r.passport_sub === id.sub && scope(r));
  const invited = id.phone && id.phoneVerified ? rows.filter((r) => r.status === "INVITED" && !r.passport_sub && r.phone === id.phone && scope(r)) : [];
  const all = [...active.map((link) => ({ link, bind: false })), ...invited.map((link) => ({ link, bind: true }))];
  const orgs = [...new Set(all.map((x) => x.link.org_id))];
  if (!all.length) return null;
  if (orgs.length > 1) return { choose: orgs };
  return all[0]!;
}

/**
 * A person invited at several organisations must pick one, but the Passport code is single-use. The product then hands back a short-lived signed
 * ticket holding the verified identity (5 minutes, HMAC with a key derived from the product token secret; a random key when none is given, which only
 * works on one instance). The browser sends the ticket with the chosen organisation; nothing in it grants access by itself: the staff link decides.
 */
export function choiceTicket(secret: string | undefined, o: { now?: () => number; ttlMs?: number } = {}) {
  const key = secret ? createHash("sha256").update(`kiorly-staff-choice:${secret}`).digest() : randomBytes(32);
  const now = o.now ?? (() => Date.now()); const ttl = o.ttlMs ?? 300_000;
  const mac = (p: string) => createHmac("sha256", key).update(p).digest("base64url");
  return {
    issue(id: PassportIdentity): string { const p = Buffer.from(JSON.stringify({ ...id, exp: now() + ttl })).toString("base64url"); return `${p}.${mac(p)}`; },
    read(ticket: string): PassportIdentity {
      const [p, m] = String(ticket).split("."); if (!p || !m) throw fail("bad choice ticket");
      const want = Buffer.from(mac(p)), got = Buffer.from(m); if (want.length !== got.length || !timingSafeEqual(want, got)) throw fail("bad choice ticket");
      let x: PassportIdentity & { exp: number }; try { x = JSON.parse(Buffer.from(p, "base64url").toString()); } catch { throw fail("bad choice ticket"); }
      if (typeof x.exp !== "number" || x.exp < now()) throw fail("choice ticket expired");
      return { sub: x.sub, phone: x.phone, phoneVerified: x.phoneVerified, name: x.name, email: x.email };
    },
  };
}
