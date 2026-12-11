import type { Attestor, PacsAdapter, PatientPort, PayPort, NotificationPort } from "@kiorly/radiology-domain";
import type { SecretStore, PacsPolicy, PacsLogger, DriveEndpoints } from "@kiorly/radiology-adapters";
import type { Db, Tx } from "./db.ts";
import type { TokenService, Principal } from "./auth.ts";
import type { MarketplacePassportClient, PassportConn } from "./kiorex-passport.client.ts";

/** Google Drive runtime. `mode: "mock"` talks to the in-process mock server (test mode); `real` needs the founder-provided OAuth client (secret references, never values). */
export interface DriveRuntime {
  mode: "mock" | "real";
  endpoints: DriveEndpoints;
  redirectUri: string;
  clientIdRef: string; clientSecretRef: string;
  chunkBytes?: number; fetch?: typeof fetch;
}

export interface Deps {
  db: Db; attestor: Attestor; pacs: PacsAdapter; patients: PatientPort; pay: PayPort; notify: NotificationPort;
  tokens: TokenService; imageSecret: string; /** S23 QR self check-in signing secret (RM_CHECKIN_SECRET); absent = self check-in answers NOT_CONFIGURED */ checkinSecret?: string; /** S08 shared Kiorex survey link: the product's client key and webhook secret toward Kiorex (RM_KIOREX_CLIENT_KEY, KX_SECRET_RADIOLOGY_WEBHOOK); absent = invitations without a link */ surveySigner?: { clientKey: string; secret: string }; /** S08 replies to Kiorex reviews: the Kiorex API origin and the partner key and secret (KIOREX_API_URL, RM_KIOREX_CLIENT_KEY, KX_SECRET_RADIOLOGY_WEBHOOK); absent = NOT_CONFIGURED */ kiorexReviews?: { baseUrl: string; clientKey: string; secret: string; fetch?: typeof fetch }; /** S21 referrer sign-in through Kiorex Passport (same issuer; client RM_PASSPORT_REFERRER_CLIENT_ID); absent = referrer accounts NOT_CONFIGURED */ referrerPassport?: { exchange(i: { code: string; codeVerifier: string; redirectUri: string; nonce?: string }): Promise<{ sub: string; phone: string | null; phoneVerified: boolean; name: string | null }>; publicConfig(): Promise<unknown> } | null; now: () => string;
  /** ADR-101: hub callback secrets (current, previous), by value from secret references in main.ts. Absent = the callback answers COMMS_NOT_CONFIGURED. */
  commsCallbackSecrets?: string[];
  /** WS5 Kiorly Pay: the signed product client (@kiorex/pay-contract ./client), the product callback secrets (current, previous) and the verifier (@kiorex/contracts verifyWebhook). Absent = online payment answers PAY_NOT_CONFIGURED. */
  payClient?: import("@kiorly/vertical-framework").PayClientPort | null; payCallbackSecrets?: string[]; payVerify?: import("@kiorly/vertical-framework").CallbackVerifier;
  /** E33 subscription (commerce-kernel): RM_BILLING_MODE ("real" = Kiorly Pay, else the kernel mock), the saved-method charge toward the Kiorly SaaS merchant, its tenant id (KIORLY_PAY_SAAS_ORG_ID), the policy JSON (RM_SUBSCRIPTION_POLICY_JSON); tests inject `billing`. */
  billingMode?: () => string | undefined; chargeSavedMethod?: import("@kiorly/commerce-kernel").KiorlyPayChargeSavedMethod | null; saasOrgId?: string; subscriptionPolicyJson?: string; billing?: import("@kiorly/commerce-kernel").BillingChargePort;
  /** E20 Playbook feed (contracts 1.70.0 RAD_LOINC_PLAYBOOK): the platform origin and this product's credential (reference-sync feedConn); absent = not configured. Tests inject the fetch. */
  referenceFeed?: import("./reference-sync.ts").FeedConn | null; referenceFetch?: typeof fetch;
  /** Tests only: awaited by a reconciliation run after it has read both sides and before it records matches (a barrier that proves the concurrency guard). */
  reconBarrier?: () => Promise<void>;
  /** GA self-serve sign-up (RM_SELF_SIGNUP, default on; "off" closes it). */
  selfSignup?: boolean;
  /** G-XP-01: the Passport the partner API trusts (issuer, audience, JWKS URL, allow-listed clients). Absent = every partner call answers 503 PARTNER_API_NOT_CONFIGURED. */
  partnerTrust?: import("./passport-token.ts").PassportTrust | null;
  /** Tests only: an injected verifier (the real one is built from partnerTrust). */
  partnerVerify?: (authorization: string | undefined, scope: string) => Promise<import("./passport-token.ts").ServiceCaller>;
  /** ADR-101: per-organisation hub mode (set by buildApp). In "primary" the hub carries push, so the ProviderHost push path is skipped. */
  commsMode?: (orgId: string) => Promise<"off" | "shadow" | "primary">;
  /** HMAC key for the National ID blind index (RM_IDENTITY_KEY, 16+ characters). Optional: without it a National ID is refused with NATIONAL_ID_NOT_CONFIGURED. */
  identityKey?: string;
  /** contracts 1.57.0 /vertical/v1: the Kiorex clients allowed to call (client key and HMAC secret by value from a secret reference). Empty = every call answers 401. */
  verticalClients?: import("./vertical.ts").VerticalClient[];
  /** S17: the TrueType font for shaped PDFs (RM_PDF_FONT_PATH, parsed by the engine). Absent = Latin-only PDF plus the printable HTML. */
  pdfFont?: import("@kiorex/engines").pdfDocument.Font;
  /** Kiorex Passport scan (provider side). Absent = the in-process mock (KIOREX_PASSPORT_MODE=mock is the default). `conn` returns the registered RADIOLOGY partner credentials for real mode. */
  passport?: { client: MarketplacePassportClient; conn: () => PassportConn | null };
  /** Secret store for PACS credentials and Drive tokens. Absent = the PACS and Drive integrations answer SECRETS_NOT_CONFIGURED (fail closed). */
  secrets?: SecretStore;
  pacsPolicy?: PacsPolicy; pacsLogger?: PacsLogger;
  /** Google Drive export. Absent = off (DRIVE_NOT_CONFIGURED). */
  drive?: DriveRuntime;
  /** Public base URL of this API as seen by the viewer (for the DICOMweb proxy root returned at viewer launch). */
  publicBaseUrl?: string;
  /** Provider layer (E45 E47 E34 E38): environment, injected transports (tests use recorded exchanges) and the secret source for "env:NAME" references. */
  /** RM_MODE=production: no simulated provider fixture may run (a family with no sandbox or live adapter fails closed). */
  productionMode?: boolean;
  providerEnvironment?: "dev" | "test" | "staging" | "prod"; providerHttp?: import("@kiorex/engines").providers.HttpTransport; providerStream?: import("@kiorex/engines").providers.StreamTransport; providerSecrets?: Record<string, string | undefined>;
  /** Internal wiring (set by buildApp): provider wiring used by uploads and critical-finding delivery. */
  providerWiring?: import("./providers.ts").ProviderWiring;
  /** E48: seal only audit rows older than this (default 5 minutes); tests set 0. */
  auditSealMarginMs?: number;
  /** Internal wiring (set by buildApp): per-tenant PACS and the release hook. Do not set from outside. */
  pacsFor?: (orgId: string) => Promise<PacsAdapter>;
  onReportReleased?: (c: Tx, p: Principal, r: { reportId: string; versionNo: number; examId: string }) => Promise<void>;
}
