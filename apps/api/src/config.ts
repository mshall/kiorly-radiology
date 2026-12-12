/**
 * Kiorly Radiology startup configuration (parity with Kiorly Dental's loadDentalConfig). Pure: reads the environment, returns the checked values, or throws with
 * EVERY problem listed, so an operator fixes them in one round instead of one restart per missing value.
 *  - RM_MODE=simulated: in-process simulators for local development and kx-test; refused when KX_ENV is pilot or prod.
 *  - RM_MODE=production: real secrets of real strength, HTTPS public URL, no mock Drive, no mock Passport, no loopback PACS exemption; provider families with
 *    no sandbox or live adapter fail closed (src/providers.ts), never the simulated fixture.
 */
import { withKiorlyEnv } from "./env-alias.ts";
export type RadiologyMode = "simulated" | "production";
export interface RadiologyConfig { mode: RadiologyMode; kxEnv: string }

export function loadRadiologyConfig(raw: NodeJS.ProcessEnv): RadiologyConfig {
  const env = withKiorlyEnv(raw);
  const problems: string[] = [];
  const mode = env.RM_MODE;
  if (mode !== "simulated" && mode !== "production") problems.push("RM_MODE must be simulated (local development, in-process simulators) or production (no simulators; unconfigured dependencies fail closed)");
  const kxEnv = (env.KX_ENV ?? "dev").trim();
  if (mode === "simulated" && ["pilot", "prod"].includes(kxEnv)) problems.push(`RM_MODE=simulated is refused in KX_ENV=${kxEnv}: simulated providers never run on pilot or production`);
  if (mode === "production") {
    if (!/^postgres(ql)?:\/\//.test(env.DATABASE_URL ?? "")) problems.push("DATABASE_URL is required (postgres:// or postgresql://)");
    for (const k of ["RM_TOKEN_SECRET", "RM_ATTESTATION_SECRET", "RM_IMAGE_SECRET"]) if (!env[k] || env[k]!.length < 32) problems.push(`${k} is required, at least 32 characters`);
    if (!env.RM_SECRETS_KEY || Buffer.from(env.RM_SECRETS_KEY, "base64").length !== 32) problems.push("RM_SECRETS_KEY is required: base64 of exactly 32 bytes");
    if (!/^https:\/\/[^\s/]+/.test(env.RM_PUBLIC_BASE_URL ?? "")) problems.push("RM_PUBLIC_BASE_URL is required and must be https");
    if (env.NODE_ENV !== "production") problems.push("NODE_ENV must be production (development sign-in is switched off only then)");
    if (env.RM_DRIVE_MODE === "mock") problems.push("RM_DRIVE_MODE=mock is refused in production (the in-process mock Drive auto-consents)");
    if (env.KIORLY_PASSPORT_MODE === "mock") problems.push("KIORLY_PASSPORT_MODE=mock is refused in production");
    // Kiorly Connect: unset = Connect answers SECRETS_NOT_CONFIGURED (fail closed); set but weak or the public development key = refuse to start
    if (env.INTEGRATION_KEK !== undefined && (env.INTEGRATION_KEK.length < 32 || env.INTEGRATION_KEK === "dev-kek-change-me-dev-kek-change-me!")) problems.push("INTEGRATION_KEK must be at least 32 characters and not the development key");
    if (env.RM_PACS_ALLOW_LOOPBACK_HTTP === "true") problems.push("RM_PACS_ALLOW_LOOPBACK_HTTP=true is for development only");
    if (env.RM_METRICS_TOKEN !== undefined && env.RM_METRICS_TOKEN.length < 24) problems.push("RM_METRICS_TOKEN must be at least 24 characters when set");
  }
  if (env.RM_DRIVE_MODE && !["off", "mock", "real"].includes(env.RM_DRIVE_MODE)) problems.push("RM_DRIVE_MODE must be off, mock or real");
  if (env.RM_PACS_MANAGED_ARCHIVES && !env.RM_PACS_MANAGED_ARCHIVES.split(",").every((x) => /^[A-Za-z0-9.-]+=[A-Za-z0-9_.:-]+$/.test(x.trim()))) problems.push("RM_PACS_MANAGED_ARCHIVES must be host=<organisation id>[,host=<organisation id>]");
  const payVars = ["KIORLY_PAY_URL", "KIORLY_PAY_PRODUCT_KEY", "KX_SECRET_PAY_PRODUCT"].filter((k) => !!env[k]);
  if (payVars.length && payVars.length < 3) problems.push("Kiorly Pay needs all of KIORLY_PAY_URL, KIORLY_PAY_PRODUCT_KEY and KX_SECRET_PAY_PRODUCT (or none)");
  if (mode === "production" && env.KIORLY_PAY_URL && !/^https:\/\//.test(env.KIORLY_PAY_URL)) problems.push("KIORLY_PAY_URL must be https in production");
  if (payVars.length === 3 && !env.KX_SECRET_PAY_CALLBACK) problems.push("Kiorly Pay needs KX_SECRET_PAY_CALLBACK to verify the gateway's callbacks (status comes only from them)");
  if (env.KX_SECRET_PAY_CALLBACK && env.KX_SECRET_PAY_CALLBACK.length < 32) problems.push("KX_SECRET_PAY_CALLBACK must be at least 32 characters");
  // RM_PASSPORT_ISSUER alone is valid since 4 Dec 2026: staff sign-in uses it; the partner API stays closed (503) until RM_PARTNER_CLIENT_IDS is set too
  if (env.RM_PARTNER_CLIENT_IDS && !env.RM_PASSPORT_ISSUER) problems.push("RM_PARTNER_CLIENT_IDS needs RM_PASSPORT_ISSUER (the partner API trusts only that Passport)");
  if (mode === "production" && env.RM_PASSPORT_ISSUER && !/^https:\/\//.test(env.RM_PASSPORT_ISSUER)) problems.push("RM_PASSPORT_ISSUER must be https in production");
  if (problems.length) throw new Error(`Kiorly Radiology refuses to start:\n - ${problems.join("\n - ")}`);
  return { mode: mode as RadiologyMode, kxEnv };
}
