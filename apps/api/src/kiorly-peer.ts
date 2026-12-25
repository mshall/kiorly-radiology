/**
 * W511 (Business-without-Marketplace, D1, Radiology; pattern of Pharmacy PR 108 and Lab PR 81): which Kiorly host an outbound caller may use, and no silent
 * loopback in production. Every resolver returns `null` in production when nothing is configured and the caller answers its own typed refusal before any send.
 *  - Marketplace connection request: `KIORLY_MARKETPLACE_BASE_URL` (new, optional), `KIORLY_BASE_URL`, `KIORLY_API_URL` (unchanged), then the developer loopback host outside production.
 *  - Passport scan partner: `KIORLY_PASSPORT_BASE_URL` (new, optional), then `KIORLY_BASE_URL` (unchanged); never a loopback default.
 *  - Intake callback base (this product's own API origin, sent to Kiorly): `PUBLIC_API_BASE_URL`; in production else the validated `RM_PUBLIC_BASE_URL`; outside production else the local port.
 */
type Env = Record<string, string | undefined>;
export const KIORLY_DEV_HOST = "http://localhost:4000";
const clean = (v: string | undefined): string | undefined => { const t = v?.trim(); return t ? t : undefined; };
const strip = (u: string): string => u.replace(/\/+$/, "").replace(/\/api\/v1$/, "");
const isProduction = (env: Env): boolean => env.RM_MODE === "production";

export function kiorlyMarketplaceBase(env: Env = process.env): string | null {
  const explicit = clean(env.KIORLY_MARKETPLACE_BASE_URL) ?? clean(env.KIORLY_BASE_URL) ?? clean(env.KIORLY_API_URL);
  if (explicit) return strip(explicit);
  return isProduction(env) ? null : KIORLY_DEV_HOST;
}

export function kiorlyPassportBase(env: Env = process.env): string | null {
  const explicit = clean(env.KIORLY_PASSPORT_BASE_URL) ?? clean(env.KIORLY_BASE_URL);
  return explicit ? explicit : null;
}

/** The registered RADIOLOGY partner credentials for the real Passport client, or `null` (the client then answers 503 PASSPORT_NOT_CONNECTED). */
export function passportConn(env: Env = process.env): { baseUrl: string; clientKey: string; clientSecret: string } | null {
  const baseUrl = kiorlyPassportBase(env), clientKey = env.KIORLY_PARTNER_CLIENT_KEY, clientSecret = env.KIORLY_PARTNER_CLIENT_SECRET;
  return baseUrl && clientKey && clientSecret ? { baseUrl, clientKey, clientSecret } : null;
}

export function publicApiBase(env: Env = process.env): string | null {
  const explicit = clean(env.PUBLIC_API_BASE_URL) ?? (isProduction(env) ? clean(env.RM_PUBLIC_BASE_URL) : undefined);
  if (explicit) return explicit.replace(/\/+$/, "");
  return isProduction(env) ? null : `http://localhost:${env.PORT ?? "3300"}`;
}
