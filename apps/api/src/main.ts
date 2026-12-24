import { parseAllowList, tcpStreamTransport } from "@kiorly/radiology-adapters";
import { feedConn } from "./reference-sync.ts";
import { passportSignIn } from "@kiorly/vertical-framework";
import { HmacAttestor, SimulatedPacs } from "@kiorly/radiology-domain";
import { readFileSync } from "node:fs";
import { pdfDocument } from "@kiorly/engines";
/** S17: the shaped-PDF font (a TrueType file the deployment supplies). A missing or unreadable file keeps the Latin PDF and is logged, never fatal. */
const pdfFontFrom = (path?: string) => { if (!path) return {}; try { return { pdfFont: pdfDocument.parseTrueType(readFileSync(path), "ReportFont") }; } catch (e) { console.error(`pdf font not loaded: ${(e as Error).message}`); return {}; } };
import { MockDrive, GOOGLE_ENDPOINTS, DEFAULT_POLICY } from "@kiorly/radiology-adapters";
import type { PacsLogger } from "@kiorly/radiology-adapters";
import { pgSecretStore } from "./secret-store.ts";
import type { DriveRuntime } from "./deps.ts";
import { Db } from "./db.ts";
import { TokenService } from "./auth.ts";
import { staffSignIn } from "./staff-signin.ts";
import { buildApp } from "./app.ts";
import { buildServer } from "./http.ts";
import { identityFeatureEnabled } from "./patient-identity.ts";
import { noPacs, noPay, manualIdentity, webhookNotifier, unconfiguredNotifier } from "./production-adapters.ts";
import { MockMarketplacePassportClient, RealMarketplacePassportClient, passportMode } from "./kiorly-passport.client.ts";
import { signedWebhookSender } from "@kiorly/vertical-framework";
import { dispatchOutbox } from "./outbox.ts";
import { contractPort, RADIOLOGY_AGGREGATES } from "./wire.ts";
import { commsClient } from "@kiorly/engines";
import { createPayClient } from "@kiorly/pay-contract/client";
import { signControlPlaneRequest, verifyWebhook } from "@kiorly/contracts";
import { loadRadiologyConfig } from "./config.ts";
import { installFlagCache } from "./flag-snapshot-cache.ts";
import { createRadiologyFlagConsumer, flagCacheConfig } from "./radiology-flag-snapshot.factory.ts";
import { guardedFetch } from "./marketplace-circuit.ts";

// Fails closed: refuses to start without real secrets (no defaults). PSP, PACS and notification adapters are NOT wired here:
// ports are filled with in-process simulators only when RM_MODE=simulated (local development), never silently.
const env = process.env;
// every problem is listed at once (src/config.ts); simulated mode is refused on pilot and prod
const { mode } = loadRadiologyConfig(env);
const db = new Db(env.DATABASE_URL ?? "");
await db.migrate();
const tokens = new TokenService(env.RM_TOKEN_SECRET);
const attestor = new HmacAttestor(env.RM_ATTESTATION_SECRET);
const publicBaseUrl = (env.RM_PUBLIC_BASE_URL ?? `http://localhost:${env.PORT ?? 4600}`).replace(/\/$/, "");
// PACS and Drive integrations. Both are off per organisation until a feature flag is enabled with gate evidence; Drive is also off per deployment unless RM_DRIVE_MODE is mock or real.
const secrets = env.RM_SECRETS_KEY ? pgSecretStore(db, env.RM_SECRETS_KEY) : undefined;
const pacsLogger: PacsLogger = { event: (name, f) => console.log(JSON.stringify({ name, ...f })) }; // closed field set: op, status, code, ms. No PHI is representable.
const pacsPolicy = { ...DEFAULT_POLICY, allowInsecureLoopback: env.RM_PACS_ALLOW_LOOPBACK_HTTP === "true", allowedHosts: env.RM_PACS_ALLOWED_HOSTS ? env.RM_PACS_ALLOWED_HOSTS.split(",").map((x) => x.trim()).filter(Boolean) : undefined,
  // RM_PACS_MANAGED_ARCHIVES=orthanc=<orgId>[,host2=<orgId2>]: the deployment's own archive containers, each bound to one organisation (plain HTTP inside the container network only)
  managedArchives: env.RM_PACS_MANAGED_ARCHIVES ? Object.fromEntries(env.RM_PACS_MANAGED_ARCHIVES.split(",").map((x) => x.trim().split("=") as [string, string]).filter(([h, o]) => h && o)) : undefined };
let drive: DriveRuntime | undefined;
const driveMode = env.RM_DRIVE_MODE ?? "off";
if (driveMode === "mock") {
  // TEST MODE: an in-process mock Drive and OAuth server. Never reaches Google. Auto-consents so the flow can be clicked through locally.
  const mock = new MockDrive(); const endpoints = await mock.start();
  env.KX_SECRET_GOOGLE_CLIENT_ID ??= mock.clientId; env.KX_SECRET_GOOGLE_CLIENT_SECRET ??= mock.clientSecret;
  drive = { mode: "mock", endpoints, redirectUri: `${publicBaseUrl}/v1/integrations/drive/callback`, clientIdRef: "env:KX_SECRET_GOOGLE_CLIENT_ID", clientSecretRef: "env:KX_SECRET_GOOGLE_CLIENT_SECRET" };
} else if (driveMode === "real") {
  // REAL MODE: the founder-provided OAuth client (KX_SECRET_GOOGLE_CLIENT_ID / KX_SECRET_GOOGLE_CLIENT_SECRET) and a registered redirect URI. Without them every connect attempt answers DRIVE_NOT_CONFIGURED.
  drive = { mode: "real", endpoints: GOOGLE_ENDPOINTS, redirectUri: env.RM_DRIVE_REDIRECT_URI ?? `${publicBaseUrl}/v1/integrations/drive/callback`, clientIdRef: "env:KX_SECRET_GOOGLE_CLIENT_ID", clientSecretRef: "env:KX_SECRET_GOOGLE_CLIENT_SECRET" };
} else if (driveMode !== "off") throw new Error("RM_DRIVE_MODE must be off, mock or real");
// Stage 1 of the marketplace/provider separation: last-known-good flag cache. Off (standalone, today's behaviour) unless KIORLY_CONTROL_PLANE_URL is set; a half-configured control plane refuses to start.
const flagCfg = flagCacheConfig(env, "kiorly-radiology");
if (flagCfg) { const fc = createRadiologyFlagConsumer(flagCfg, env); await fc.loadPersisted(); installFlagCache(fc); fc.startPolling(); }
const app = buildApp({
  secrets, pacsPolicy, pacsLogger, drive, publicBaseUrl,
  db, attestor, tokens, imageSecret: env.RM_IMAGE_SECRET ?? "", checkinSecret: env.RM_CHECKIN_SECRET, ...(env.KIORLY_API_URL && env.RM_KIORLY_CLIENT_KEY && env.KX_SECRET_RADIOLOGY_WEBHOOK ? { kiorlyReviews: { baseUrl: env.KIORLY_API_URL, clientKey: env.RM_KIORLY_CLIENT_KEY, secret: env.KX_SECRET_RADIOLOGY_WEBHOOK, fetch: guardedFetch("PARTNER_API", { timeoutMs: 8000 }) } } : {}), providerStream: tcpStreamTransport({ allowedHosts: parseAllowList(env.RM_PROVIDER_STREAM_HOSTS) }) as never, referrerPassport: env.RM_PASSPORT_ISSUER ? passportSignIn({ issuer: env.RM_PASSPORT_ISSUER, clientId: env.RM_PASSPORT_REFERRER_CLIENT_ID?.trim() || env.RM_PASSPORT_WEB_CLIENT_ID?.trim() || "kiorly-radiology-web", ...(env.RM_PASSPORT_JWKS_URL ? { jwksUrl: env.RM_PASSPORT_JWKS_URL } : {}) }) : null, ...(env.RM_KIORLY_CLIENT_KEY && env.KX_SECRET_RADIOLOGY_WEBHOOK ? { surveySigner: { clientKey: env.RM_KIORLY_CLIENT_KEY, secret: env.KX_SECRET_RADIOLOGY_WEBHOOK } } : {}), identityKey: env.RM_IDENTITY_KEY, verticalClients: env.RM_VERTICAL_CLIENT_KEY && env.KX_SECRET_RADIOLOGY_VERTICAL ? [{ clientKey: env.RM_VERTICAL_CLIENT_KEY, secret: env.KX_SECRET_RADIOLOGY_VERTICAL }] : [], ...pdfFontFrom(env.RM_PDF_FONT_PATH), now: () => new Date().toISOString(), passport: passportDeps(env, mode === "production"), productionMode: mode === "production",
  // identity at the machine is the staff record of an ID sighted (or a Passport scan) in both modes; the earlier simulated stub refused every proof, so no exam could start
  pacs: mode === "production" ? noPacs : new SimulatedPacs(), patients: manualIdentity,
  pay: mode === "production" ? noPay : { async createCharge() { throw new Error("simulated pay not configured"); }, async refund() { throw new Error("simulated pay not configured"); } },
  notify: env.RM_NOTIFY_URL ? webhookNotifier(env.RM_NOTIFY_URL, env.RM_NOTIFY_SECRET ?? "") : unconfiguredNotifier,
  commsCallbackSecrets: [env.KX_SECRET_COMMS_CALLBACK, env.KX_SECRET_COMMS_CALLBACK_PREVIOUS].filter((x): x is string => !!x),
  // WS5 Kiorly Pay: the signed product client and the callback secrets; all three of KIORLY_PAY_URL, KIORLY_PAY_PRODUCT_KEY, KX_SECRET_PAY_PRODUCT or none (src/config.ts)
  referenceFeed: feedConn(env), selfSignup: env.RM_SELF_SIGNUP !== "off",
  billingMode: () => env.RM_BILLING_MODE, saasOrgId: env.KIORLY_PAY_SAAS_ORG_ID, subscriptionPolicyJson: env.RM_SUBSCRIPTION_POLICY_JSON,
  // E33 renewals: pay-contract chargeSavedMethod toward the Kiorly SaaS merchant (model C, MIT); only reached with RM_BILLING_MODE=real and radiology.kiorly_pay on
  chargeSavedMethod: env.KIORLY_PAY_URL && env.KIORLY_PAY_PRODUCT_KEY && env.KX_SECRET_PAY_PRODUCT && env.KIORLY_PAY_SAAS_ORG_ID ? ((client, saasOrgId) => (x: { tokenId: string; payerOrgRef: string; amountMinor: number; currency: string; subjectId: string; idempotencyKey: string }) =>
    client.chargeSavedMethod(x.tokenId, { orgId: saasOrgId, customer: { orgRef: x.payerOrgRef }, amount: { amountMinor: x.amountMinor, currency: x.currency }, initiator: "MIT", subject: { type: "radiology_subscription_invoice", id: x.subjectId } } as never, { idempotencyKey: x.idempotencyKey }))(createPayClient({ baseUrl: env.KIORLY_PAY_URL, productKey: env.KIORLY_PAY_PRODUCT_KEY, productSecret: env.KX_SECRET_PAY_PRODUCT, signer: signControlPlaneRequest as never }), env.KIORLY_PAY_SAAS_ORG_ID) : null,
  payClient: env.KIORLY_PAY_URL && env.KIORLY_PAY_PRODUCT_KEY && env.KX_SECRET_PAY_PRODUCT ? createPayClient({ baseUrl: env.KIORLY_PAY_URL, productKey: env.KIORLY_PAY_PRODUCT_KEY, productSecret: env.KX_SECRET_PAY_PRODUCT, signer: signControlPlaneRequest as never }) as never : null,
  payCallbackSecrets: [env.KX_SECRET_PAY_CALLBACK, env.KX_SECRET_PAY_CALLBACK_PREVIOUS].filter((x): x is string => !!x), payVerify: verifyWebhook,
  // G-XP-01: the partner API trusts only this Passport (client-credentials tokens). Without RM_PASSPORT_ISSUER and RM_PARTNER_CLIENT_IDS it answers 503 (fail closed).
  partnerTrust: env.RM_PASSPORT_ISSUER && env.RM_PARTNER_CLIENT_IDS ? { issuer: env.RM_PASSPORT_ISSUER, audience: env.RM_PASSPORT_AUDIENCE ?? "kiorly-radiology", jwksUrl: env.RM_PASSPORT_JWKS_URL ?? `${env.RM_PASSPORT_ISSUER.replace(/\/$/, "")}/jwks`, allowedClients: env.RM_PARTNER_CLIENT_IDS.split(",").map((x) => x.trim()).filter(Boolean) } : null,
});
// ADR-101: the comms_outbox dispatcher to the Kiorly MessagingHub. Off unless KIORLY_COMMS_URL, KIORLY_COMMS_PRODUCT_KEY and the secret KX_SECRET_COMMS_PRODUCT are all set;
// rows queued while it is off (organisations with radiology.comms_via_hub on) wait durably. Every 5 s, breaker-aware, never inside a request.
if (env.KIORLY_COMMS_URL && env.KIORLY_COMMS_PRODUCT_KEY && env.KX_SECRET_COMMS_PRODUCT) {
  const http: commsClient.CommsHttp = async (r) => { const res = await fetch(r.url, { method: r.method, headers: r.headers, ...(r.body ? { body: r.body } : {}), signal: AbortSignal.timeout(r.timeoutMs) }); return { status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() }; };
  const client = new commsClient.CommsClient({ baseUrl: env.KIORLY_COMMS_URL, productKey: env.KIORLY_COMMS_PRODUCT_KEY, secret: env.KX_SECRET_COMMS_PRODUCT, http });
  const dispatcher = new commsClient.CommsDispatcher(app.commsStore as unknown as commsClient.CommsOutboxStore, client, { onFinal: (row, out) => console.log(JSON.stringify({ name: "comms_final", purpose: row.purpose, kind: out.kind })) });
  setInterval(() => { dispatcher.tick().catch((e) => console.error(`worker comms failed: ${(e as { code?: string }).code ?? "ERROR"}`)); }, 5_000).unref();
}
// Background workers: queued Drive exports and PACS report attach-backs retry with backoff and dead-letter. Errors are logged by code only.
if (env.RM_WORKERS !== "off") for (const [name, tick] of [["drive", () => app.driveTick()], ["pacs", () => app.pacsTick()], ["pacs-index", () => app.pacsIndexTick().then(() => undefined)], ["critical", () => app.escalationTick()], ["notify", () => app.notifyTick()], ["reminder", () => app.reminderTick()], ["prep", () => app.prepTick().then(() => undefined)], ["waitlist", () => app.waitlistTick().then(() => undefined)], ["recalls", () => app.recallTick().then(() => undefined)], ["feedback", () => app.feedbackTick().then(() => undefined)], ["equipment", () => app.equipmentTick().then(() => undefined)], ["holds", () => app.holdSweepTick().then(() => undefined)]] as const) setInterval(() => { tick().catch((e) => console.error(`worker ${name} failed: ${(e as { code?: string }).code ?? "ERROR"}`)); }, 30_000).unref();
// E48: scheduled audit-chain seal, off unless RM_AUDIT_SEAL_MINUTES is set. A chain that does not verify is never sealed and is logged by organisation id.
// E20: the Playbook reference feed, every six hours (a failure keeps the previous version)
// shared Financial Intelligence: file and escalate actions daily for organisations that have the launch-locked flag on
if (env.RM_WORKERS !== "off") setInterval(() => { app.fiDailyTick().catch((e) => console.error(`worker fi failed: ${(e as { code?: string }).code ?? "ERROR"}`)); }, 24 * 3_600_000).unref();
if (env.RM_WORKERS !== "off" && env.RM_REFERENCE_SYNC !== "off") setInterval(() => { app.referenceSyncTick().catch((e) => console.error(`worker reference-sync failed: ${(e as { code?: string }).code ?? "ERROR"}`)); }, 6 * 3_600_000).unref();
// E33: the commerce-kernel daily pass (renewals, dunning, downgrades to Lite, reminders); idempotent per period, so an hourly run is safe
if (env.RM_WORKERS !== "off" && env.RM_SUBSCRIPTION_TICK !== "off") setInterval(() => { app.subscriptionTick().then((r) => { if (r.errors.length) console.error(JSON.stringify({ name: "subscription_tick_errors", count: r.errors.length })); }).catch((e) => console.error(`worker subscription failed: ${(e as { code?: string }).code ?? "ERROR"}`)); }, 3_600_000).unref();
if (env.RM_AUDIT_SEAL_MINUTES && Number(env.RM_AUDIT_SEAL_MINUTES) > 0) setInterval(() => { app.auditSealTick().then((r) => { if (r.broken.length) console.error(JSON.stringify({ name: "audit_chain_broken", orgs: r.broken })); }).catch((e) => console.error(`worker audit-seal failed: ${(e as { code?: string }).code ?? "ERROR"}`)); }, Number(env.RM_AUDIT_SEAL_MINUTES) * 60_000).unref();
// E46: background retry of failed inbound events, off unless RM_INBOX_TICK=on (the inbox itself is behind the launch-locked flag radiology.inbound_inbox).
if (env.RM_INBOX_TICK === "on") setInterval(() => { app.inboxTick().catch((e) => console.error(`worker inbox failed: ${(e as { code?: string }).code ?? "ERROR"}`)); }, 30_000).unref();
// E46 outbound: signed delivery of the outbox to the Kiorly radiology webhook. Off unless the receiver URL, the client key and the secret (by reference,
// KX_SECRET_RADIOLOGY_WEBHOOK) are all set; the organisation must also be CONNECTED. Contract mismatches and 4xx refusals dead-letter (replay: /v1/outbound/events/replay).
if (env.RM_KIORLY_WEBHOOK_URL && env.RM_KIORLY_CLIENT_KEY && env.KX_SECRET_RADIOLOGY_WEBHOOK) {
  const send = signedWebhookSender({ url: env.RM_KIORLY_WEBHOOK_URL, clientKey: env.RM_KIORLY_CLIENT_KEY, secret: env.KX_SECRET_RADIOLOGY_WEBHOOK }, RADIOLOGY_AGGREGATES, contractPort);
  setInterval(() => { dispatchOutbox(db, send).catch((e) => console.error(`worker outbox failed: ${(e as { code?: string }).code ?? "ERROR"}`)); }, Number(env.RM_OUTBOX_INTERVAL_MS ?? 15_000)).unref();
}
const identityEnabled = identityFeatureEnabled(env);
if (!identityEnabled) console.warn("RM_IDENTITY_KEY is missing or shorter than 16 characters: patient identity is switched off (503 IDENTITY_NOT_CONFIGURED); the service keeps running");
buildServer(app, tokens, { db, staff: staffSignIn(db, tokens, env), metricsToken: env.RM_METRICS_TOKEN, identityEnabled, devLogin: env.NODE_ENV !== "production", i18n: { fr: env.RM_I18N_FR === "1", es: env.RM_I18N_ES === "1" } }).listen(Number(env.PORT ?? 4600), () => console.log(`kiorly-radiology api (${mode}) listening`));

/** Kiorly Passport scan: KIORLY_PASSPORT_MODE=mock (default outside production) or real (always in production). Real needs the registered RADIOLOGY partner: KIORLY_BASE_URL, KIORLY_PARTNER_CLIENT_KEY and KIORLY_PARTNER_CLIENT_SECRET (its webhook secret). */
function passportDeps(e: NodeJS.ProcessEnv, production: boolean) {
  // production never runs the mock: without partner credentials the real client answers 503 PASSPORT_NOT_CONNECTED (fail closed)
  if (passportMode(e) !== "real" && !production) return { client: new MockMarketplacePassportClient(), conn: () => null };
  const baseUrl = e.KIORLY_BASE_URL, clientKey = e.KIORLY_PARTNER_CLIENT_KEY, clientSecret = e.KIORLY_PARTNER_CLIENT_SECRET;
  return { client: new RealMarketplacePassportClient(), conn: () => (baseUrl && clientKey && clientSecret ? { baseUrl, clientKey, clientSecret } : null) };
}
// ADR-101 retention: hourly, rows final more than 7 days ago keep only recipient ref/kind/subjectRef and lose their variables (push tokens, contact data). Always on (no-op when empty); RM_COMMS_PURGE=off stops it.
if (env.RM_COMMS_PURGE !== "off") setInterval(() => { app.commsStore.purgeFinal(Date.now()).catch((e) => console.error(`worker comms-purge failed: ${(e as { code?: string }).code ?? "ERROR"}`)); }, 3_600_000).unref();
