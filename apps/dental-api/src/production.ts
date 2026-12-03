import { DomainError } from "@kiorly/vertical-framework";
import type { ImagingPort } from "@kiorly/dental-domain";
import type { Notifier } from "./core.ts";

/**
 * Kiorly Dental production mode (KD_MODE=production), parity with Radiology's RM_MODE=production.
 *
 * Nothing pretends: every dependency that is not configured fails in the safe direction, visibly.
 *  - Imaging referrals: there is no direct imaging adapter yet (referrals reach a centre through Kiorex and the Radiology engine). In production the request is
 *    kept PENDING_REFERRAL with IMAGING_NOT_CONFIGURED, retryable; it is never marked REFERRED.
 *  - Messaging: the only sender is the Kiorex MessagingHub (ADR-101, dental.comms_via_hub). The legacy notifier never sends in production: a reminder that would
 *    have used it is FAILED with NOTIFY_NOT_CONFIGURED, never "sent".
 *  - Provider families (malware scan, insurance): a family whose organisation flag is on must have a sandbox or live adapter; the simulated fixture is refused
 *    in production (settings and runtime).
 * The in-process simulators exist only in KD_MODE=simulated and are refused when KX_ENV is pilot or prod.
 */
export type DentalMode = "simulated" | "production";

export interface DentalRuntimeConfig {
  mode: DentalMode; databaseUrl: string; tokenSecret: string; port: number; kxEnv: string;
  metricsToken?: string; corsOrigins: string[]; auditSealMinutes?: number; inboxTick: boolean; commsPurge: boolean;
  comms?: { url: string; productKey: string; secret: string };
  /** WS5 Kiorly Pay: the product API and the callback secrets (current, previous). */
  pay?: { url: string; productKey: string; productSecret: string; callbackSecrets: string[] };
}

/** Pure validation of the process environment. Returns the config, or throws with EVERY problem listed (so an operator fixes them in one round). */
export function loadDentalConfig(env: NodeJS.ProcessEnv): DentalRuntimeConfig {
  const problems: string[] = [];
  const mode = env.KD_MODE;
  if (mode !== "simulated" && mode !== "production") problems.push("KD_MODE must be simulated (local development, in-process simulators) or production (no simulators; unconfigured dependencies fail closed)");
  const kxEnv = (env.KX_ENV ?? "dev").trim();
  if (mode === "simulated" && ["pilot", "prod"].includes(kxEnv)) problems.push(`KD_MODE=simulated is refused in KX_ENV=${kxEnv}: simulated providers never run on pilot or production`);
  const databaseUrl = env.DATABASE_URL ?? "";
  if (mode === "production") {
    if (!/^postgres(ql)?:\/\//.test(databaseUrl)) problems.push("DATABASE_URL is required (postgres:// or postgresql://)");
    if (!env.KD_TOKEN_SECRET || env.KD_TOKEN_SECRET.length < 32) problems.push("KD_TOKEN_SECRET is required, at least 32 characters");
    if (env.NODE_ENV !== "production") problems.push("NODE_ENV must be production (development sign-in is switched off only then)");
    for (const k of ["KD_IMAGING_MODE", "KD_NOTIFY_MODE"]) if (env[k] && env[k] !== "production") problems.push(`${k}=${env[k]} is refused: production uses no simulated adapter`);
    if (env.KD_METRICS_TOKEN !== undefined && env.KD_METRICS_TOKEN.length < 24) problems.push("KD_METRICS_TOKEN must be at least 24 characters when set");
  }
  const comms = env.KIOREX_COMMS_URL || env.KIOREX_COMMS_PRODUCT_KEY || env.KX_SECRET_COMMS_PRODUCT ? { url: env.KIOREX_COMMS_URL ?? "", productKey: env.KIOREX_COMMS_PRODUCT_KEY ?? "", secret: env.KX_SECRET_COMMS_PRODUCT ?? "" } : undefined;
  if (comms && (!comms.url || !comms.productKey || !comms.secret)) problems.push("the comms hub needs all of KIOREX_COMMS_URL, KIOREX_COMMS_PRODUCT_KEY and KX_SECRET_COMMS_PRODUCT (or none)");
  if (comms?.url && mode === "production" && !/^https:\/\//.test(comms.url)) problems.push("KIOREX_COMMS_URL must be https in production");
  const payVars = ["KIOREX_PAY_URL", "KIOREX_PAY_PRODUCT_KEY", "KX_SECRET_PAY_PRODUCT"].filter((k) => !!env[k]);
  if (payVars.length && payVars.length < 3) problems.push("Kiorly Pay needs all of KIOREX_PAY_URL, KIOREX_PAY_PRODUCT_KEY and KX_SECRET_PAY_PRODUCT (or none)");
  if (mode === "production" && env.KIOREX_PAY_URL && !/^https:\/\//.test(env.KIOREX_PAY_URL)) problems.push("KIOREX_PAY_URL must be https in production");
  if (payVars.length === 3 && (!env.KX_SECRET_PAY_CALLBACK || env.KX_SECRET_PAY_CALLBACK.length < 32)) problems.push("Kiorly Pay needs KX_SECRET_PAY_CALLBACK (32 characters or more) to verify the gateway's callbacks");
  const port = Number(env.PORT ?? 4700);
  if (!Number.isInteger(port) || port < 1 || port > 65535) problems.push("PORT must be 1 to 65535");
  const seal = env.KD_AUDIT_SEAL_MINUTES ? Number(env.KD_AUDIT_SEAL_MINUTES) : undefined;
  if (seal !== undefined && !(seal > 0)) problems.push("KD_AUDIT_SEAL_MINUTES must be a positive number when set");
  if (problems.length) throw new Error(`Kiorly Dental refuses to start:\n - ${problems.join("\n - ")}`);
  return {
    mode: mode as DentalMode, databaseUrl, tokenSecret: env.KD_TOKEN_SECRET ?? "", port, kxEnv,
    ...(env.KD_METRICS_TOKEN ? { metricsToken: env.KD_METRICS_TOKEN } : {}), corsOrigins: (env.KD_CORS_ORIGINS ?? "").split(",").map((x) => x.trim()).filter(Boolean),
    ...(seal ? { auditSealMinutes: seal } : {}), inboxTick: env.KD_INBOX_TICK === "on", commsPurge: env.KD_COMMS_PURGE !== "off", ...(comms ? { comms } : {}),
    ...(payVars.length === 3 ? { pay: { url: env.KIOREX_PAY_URL!, productKey: env.KIOREX_PAY_PRODUCT_KEY!, productSecret: env.KX_SECRET_PAY_PRODUCT!, callbackSecrets: [env.KX_SECRET_PAY_CALLBACK, env.KX_SECRET_PAY_CALLBACK_PREVIOUS].filter((x): x is string => !!x) } } : {}),
  };
}

/** Production imaging port: no imaging adapter is configured, so a referral is never claimed as sent. */
export const unconfiguredImaging: ImagingPort = {
  async requestReferral() { throw new DomainError("IMAGING_NOT_CONFIGURED", "no imaging referral route is configured for this practice"); },
};
/** Production legacy notifier: messages go only through the Kiorex MessagingHub; this one refuses, so a reminder is FAILED, never counted as sent. */
export const unconfiguredNotifier: Notifier = {
  mode: "real",
  async send() { throw new DomainError("NOTIFY_NOT_CONFIGURED", "no message channel is configured outside the Kiorex hub"); },
};
/** The simulators, for KD_MODE=simulated only. */
export const simulatedImaging: ImagingPort = { async requestReferral(i) { return { referralRef: `sim-${i.referralId}` }; } };
export const simulatedNotifier: Notifier = { mode: "simulated", async send(i) { return { providerRef: `sim-${i.idempotencyKey}` }; } };
