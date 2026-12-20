import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { DomainError } from "@kiorly/radiology-domain";
import type { App } from "./app.ts";
import type { Db } from "./db.ts";
import { handlePartnerMarketplaceRead } from "./partner-marketplace-reads.ts";
import type { TokenService, Principal } from "./auth.ts";
import { RawResponse } from "./pacs-integration.ts";
import { requestStats } from "@kiorly/engines";
import { renderNotFound, renderPortal } from "./passport-portal/portal-render.ts";
import { publicQrUrl } from "./passport-portal/portal-profile.core.ts";
import { pickLocale } from "./passport-portal/portal-strings.ts";
import { WORKSPACE_HEADER, workspaceGateOn, workspaceStale } from "./workspace-gate.ts";
import { activeFlagCache } from "./flag-snapshot-cache.ts";

const STATUS: Record<string, number> = { REPLY_NEEDS_REPHRASE: 422, REVIEW_NOT_FOUND: 404, PARTNER_ORG_MISMATCH: 403, KIOREX_UNAVAILABLE: 503, KIOREX_UNAUTHENTICATED: 502,
  WORKSPACE_STALE: 409, UNAUTHENTICATED: 401, FORBIDDEN: 403, NOT_STAFF: 403, ORG_CHOICE_REQUIRED: 409, PASSPORT_NOT_CONFIGURED: 503, PASSPORT_UNAVAILABLE: 503, DEPARTMENT_FORBIDDEN: 403, NOT_FOUND: 404, VERSION_CONFLICT: 409, SLOT_UNAVAILABLE: 409, ROOM_UNAVAILABLE: 409, DUPLICATE: 409, DUPLICATE_SUSPECTED: 409,
  ALREADY_CLAIMED: 409, INVALID_TRANSITION: 409, TERMINAL_STATE: 409, SIGNED_IMMUTABLE: 409, MARKETPLACE_CLOSED: 409, REFERRAL_NOT_VALID: 422, REFERRAL_WITHDRAWN: 409, INVALID_SIGNATURE: 401, COMMS_NOT_CONFIGURED: 503, PACS_UNAVAILABLE: 503, UPLOAD_TYPE_REJECTED: 415, UPLOAD_SIZE: 413,
  PASSPORT_TOKEN_INVALID: 400, PASSPORT_TOKEN_EXPIRED: 410, PASSPORT_TOKEN_REPLAYED: 409, PASSPORT_TOKEN_REVOKED: 403, PASSPORT_WRONG_SCOPE: 403, PASSPORT_WRONG_PURPOSE: 403, PASSPORT_GRANT_REQUIRED: 403, PASSPORT_SUBJECT_UNAVAILABLE: 403,
  PASSPORT_APPROVAL_NOT_FOUND: 404, PASSPORT_DISABLED: 409, PASSPORT_NOT_AVAILABLE: 503, PASSPORT_RATE_LIMITED: 429, PASSPORT_UNREACHABLE: 503, PASSPORT_NOT_CONNECTED: 503, PASSPORT_REFUSED: 400, PASSPORT_REF_INVALID: 400, PASSPORT_REF_ALREADY_LINKED: 409,
  PACS_AUTH: 502, PACS_TIMEOUT: 504, PACS_TLS: 502, PACS_NOT_FOUND: 404, PACS_CONFIG: 422, FEATURE_DISABLED: 409, FOUR_EYES_REQUIRED: 403, CONTRAST_RADIOLOGIST_REQUIRED: 403, STRUCTURED_MODALITY_MISMATCH: 409, SLOT_TAKEN: 409, HOLD_EXPIRED: 409, HOLD_MISMATCH: 409, SLOT_NOT_BOOKABLE: 409, TEMPLATE_NOT_PUBLISHED: 409, IDENTITY_NOT_VERIFIED: 409, NO_CONTRACTED_PRICE: 409, INSURANCE_ILLEGAL_TRANSITION: 409, INSURANCE_REAL_PAYER_REFUSED: 403, INSURANCE_OVERPAYMENT: 409, LEGAL_REVIEW_REQUIRED: 409, ANSWER_REQUIRED: 400, SIGNATURE_REQUIRED: 400, GUARDIAN_REQUIRED: 400, CREDENTIAL_NOT_VERIFIABLE: 409, SECRETS_NOT_CONFIGURED: 503, SECRET_NOT_FOUND: 422, SECRET_REF_INVALID: 400, SECRET_VALUE_INVALID: 400,
  DRIVE_NOT_CONFIGURED: 503, DRIVE_NOT_CONNECTED: 409, CONSENT_REQUIRED: 400, OAUTH_STATE_INVALID: 400, OAUTH_STATE_EXPIRED: 410, DRIVE_CONSENT_DENIED: 403, NO_STUDY: 409, REPORT_NOT_RELEASED: 409, VIEWER_NOT_CONFIGURED: 409,
  PEER_REVIEW_REQUIRED: 409, SELF_REVIEW_FORBIDDEN: 403, INVALID_TEMPLATE: 400, TEMPLATE_MODALITY_MISMATCH: 409, INVALID_EXPIRY: 400, NO_CHARGES: 409, AE_TITLE_REQUIRED: 409, INVALID_AE_TITLE: 400, MPPS_INVALID: 400, INVALID_ONBOARDING: 400, PDF_FONT_REQUIRED: 415, SEAL_BROKEN: 409, AUDIT_CHAIN_BROKEN: 409, NOT_A_CLINICIAN: 403, CREDENTIAL_NOT_VERIFIED: 403, LICENCE_EXPIRED: 403, SELF_APPROVAL_FORBIDDEN: 403, STATION_BUSY: 409, PROVIDER_ERROR: 502, PROVIDER_NOT_CONFIGURED: 503, UPLOAD_QUARANTINED: 422, UPLOAD_NOT_VERIFIED_CLEAN: 422, CONFLICT_RETRY: 409, REASON_REQUIRED: 400, REFUND_NEEDS_APPROVAL: 409, VERIFY_BUSY: 409, SECOND_PERSON_REQUIRED: 403,
  BAD_REQUEST: 400, USE_KIORLY_PAY: 409, MARKETPLACE_PAYMENT_NOT_ENABLED: 409, PAY_NOT_CONFIGURED: 503, CHECKOUT_HOST_NOT_ALLOWED: 502, PAY_UNAVAILABLE: 503, ONLINE_PAY_NOT_CONFIGURED: 409, NOTHING_DUE: 409, BOOKING_CLOSED: 409, REFUND_EXCEEDS_PAID: 409, PAY_MERCHANT_SCOPE: 403, PAY_NO_ELIGIBLE_PROVIDER: 422, PAY_REFUND_EXCEEDS_CAPTURE: 409, PAY_NOT_REFUNDABLE: 409,
  DATE_INVALID: 400, DEV_ROLE_UNKNOWN: 400, PATIENT_LINKED_TO_OTHER_PASSPORT: 409, PATIENT_ALREADY_EXISTS: 409, DRAFT_REQUIRED: 400, PATIENT_KEY_REQUIRED: 400,
  NATIONAL_ID_INVALID: 400, DOUBLE_COUNT: 409, EVIDENCE_NOT_FOUND: 422, PATIENT_INCOMPLETE: 400, NATIONAL_ID_NOT_CONFIGURED: 503, IDENTITY_NOT_CONFIGURED: 503, EXTERNAL_KEY_CONFLICT: 409, EXAM_PATIENT_MISMATCH: 409, STUDY_ASSOCIATION_MISMATCH: 409, STUDY_ASSOCIATED_WITH_OTHER_EXAM: 409, STUDY_NOT_ON_HOLD: 409, STUDY_REJECTED_FOR_EXAM: 409, 
};
const status = (e: unknown) => (e instanceof DomainError ? (e.code === "INVALID_INPUT" ? 400 : STATUS[e.code] ?? 422) : e instanceof TypeError ? 400 : 500);

/** Fixed-window limiter for the unauthenticated verify endpoint (per client key). */
export class RateLimiter {
  private hits = new Map<string, { n: number; reset: number }>();
  private readonly max: number; private readonly windowMs: number;
  constructor(max: number, windowMs: number) { this.max = max; this.windowMs = windowMs; }
  allow(key: string, now = Date.now()): boolean { const h = this.hits.get(key); if (!h || h.reset <= now) { this.hits.set(key, { n: 1, reset: now + this.windowMs }); return true; } h.n++; return h.n <= this.max; }
}

type Handler = (ctx: { p: Principal; body: any; raw: string; params: string[]; query: URLSearchParams; headers: IncomingMessage["headers"] }) => Promise<unknown>;
interface Route { method: string; path: string; re: RegExp; auth: boolean; h: Handler }

/** The Passport subject of a staff session lives on its staff link; a session without one (dev sign-in) is not gated. */
async function staffWorkspaceStale(app: App, p: Principal, contextId: string | string[] | undefined): Promise<boolean> {
  const sub = await app.passportSubOf(p.orgId, p.userId);
  return !!sub && workspaceStale({ sub, localOrgId: p.orgId, contextId });
}

export function buildServer(app: App, tokens: TokenService, opts: { db?: Db; staff?: import("./staff-signin.ts").StaffSignIn; metricsToken?: string; verifyLimiter?: RateLimiter; signupLimiter?: RateLimiter; webRoot?: string; devLogin?: boolean; /** rollout of the French and Spanish interface (platform.i18n_fr, platform.i18n_es); both OFF unless the environment turns them on */ i18n?: { fr?: boolean; es?: boolean }; /** false = RM_IDENTITY_KEY missing in production: the identity routes answer 503 (safe boot). Default true. */ identityEnabled?: boolean; /** request statistics for GET /v1/ops/slo (tests inject their own) */ stats?: requestStats.ApiStats } = {}): Server & { routeTable: { method: string; path: string; auth: boolean }[] } {
  const stats = opts.stats ?? new requestStats.ApiStats(); const AVAILABILITY = { name: "api-availability", target: 0.999 };
  const sloReport = () => ({ ...requestStats.availabilityReport(stats, AVAILABILITY), latency: stats.summary(() => true, 60) });
  const limiter = opts.verifyLimiter ?? new RateLimiter(30, 60_000);
  const signupLimiter = opts.signupLimiter ?? new RateLimiter(5, 3_600_000);
  const routes: Route[] = [];
  const DOC_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
  const counters = new Map<string, number>(); const bump = (k: string) => counters.set(k, (counters.get(k) ?? 0) + 1);
  /** Prometheus text format. Counters are per process; gauges come from the database. No labels carry tenant or patient data. */
  async function renderMetrics(): Promise<string> {
    const g = await app.opsGauges().catch(() => null); const lines = ["# TYPE rm_http_requests_total counter"];
    for (const [k, v] of [...counters].sort()) lines.push(`rm_http_requests_total{class="${k}"} ${v}`);
    if (g) for (const [k, v] of Object.entries(g)) lines.push(`# TYPE rm_${k} gauge`, `rm_${k} ${v}`);
    const fm = activeFlagCache()?.meta(); // flag cache gauges: versions, ages and counts only
    if (fm) for (const [k, v] of Object.entries({ flag_cache_age_seconds: fm.ageSeconds ?? -1, flag_cache_state_code: ["FRESH", "STALE", "EXPIRED", "COLD"].indexOf(fm.state), flag_cache_refresh_failed_total: fm.refreshFailed, flag_cache_consecutive_failures: fm.consecutiveFailures, flag_cache_stale_reads_total: fm.servedStaleReads })) lines.push(`# TYPE rm_${k} gauge`, `rm_${k} ${v}`);
    for (const [w, b] of Object.entries(requestStats.availabilityReport(stats, AVAILABILITY).alert.burn)) lines.push(`rm_slo_burn_rate{slo="${AVAILABILITY.name}",window="${w}"} ${Number.isFinite(b) ? b : 1e9}`);
    lines.push("rm_up 1"); return lines.join("\n") + "\n";
  }
  const add = (method: string, path: string, h: Handler, auth = true) => routes.push({ method, path, re: new RegExp(`^${path.replace(/:[a-z]+/gi, "([^/]+)")}$`), auth, h });
  const B = (x: any, k: string) => x?.[k];

  // Staff sign-in through Kiorly Passport (staff-signin.ts): what the sign-in page offers, the code exchange, and staff links for centre admins
  // Without opts.staff (tests, tools) the staff links still work and Passport reports NOT_CONFIGURED
  {
    const st = opts.staff ?? app.staffLinks;
    add("GET", "/v1/auth/config", async () => ({ ...(await st.config(!!opts.devLogin) as object), i18n: { fr: opts.i18n?.fr === true, es: opts.i18n?.es === true } }), false);
    add("POST", "/v1/auth/passport", ({ body }) => st.signIn(body ?? {}), false);
    add("GET", "/v1/staff", ({ p }) => st.list(p));
    add("POST", "/v1/staff", ({ p, body }) => st.invite(p, body ?? {}));
    add("POST", "/v1/staff/:id/revoke", ({ p, params }) => st.revoke(p, params[0]!));
  }
  // S12 credential register: signing and rule approval are decided from it (never from the token)
  add("GET", "/v1/credentials", ({ p, query }) => app.listCredentials(p, query.get("staffRef") ?? undefined));
  add("POST", "/v1/credentials", ({ p, body }) => app.addCredential(p, body ?? {}));
  add("POST", "/v1/credentials/:id/verify", ({ p, params }) => app.verifyCredential(p, params[0]!));
  add("POST", "/v1/credentials/:id/suspend", ({ p, params, body }) => app.suspendCredential(p, params[0]!, body?.reason));
  add("POST", "/v1/credentials/:id/revoke", ({ p, params, body }) => app.revokeCredential(p, params[0]!, body?.reason));
  add("GET", "/v1/credentials/right", ({ p, query }) => app.credentialRight(p, query.get("right") ?? "report-signing", query.get("staffRef") ?? undefined));
  add("GET", "/v1/credentials/alerts", ({ p }) => app.credentialAlerts(p));
  add("POST", "/v1/credentials/alerts/raise", ({ p }) => app.credentialAlerts(p, { raise: true }));
  // S01 holds (front desk; the partner API holds for the Kiorly app)
  add("POST", "/v1/holds", ({ p, body }) => app.placeBookingHold(p, body ?? {}));
  add("GET", "/v1/holds/:id", ({ p, params }) => app.getBookingHold(p, params[0]!));
  add("POST", "/v1/holds/:id/release", ({ p, params }) => app.releaseBookingHold(p, params[0]!));
  add("GET", "/v1/exams/:id/priors", ({ p, params, query }) => app.examPriors(p, params[0]!, { includeOther: query.get("all") === "1" })); // R01
  // R02 / R12 follow-ups from coded assessments (centre-approved rules only)
  add("GET", "/v1/followups", ({ p, query }) => app.listFollowups(p, { status: query.get("status") ?? undefined, dueBefore: query.get("dueBefore") ?? undefined, scheme: query.get("scheme") ?? undefined }));
  add("GET", "/v1/screening/programme", ({ p, query }) => app.screeningProgramme(p, { scheme: query.get("scheme") ?? undefined, from: query.get("from") ?? undefined, to: query.get("to") ?? undefined }));
  add("GET", "/v1/followups/:id/letter", async ({ p, params, query }) => { const o = await app.recallLetter(p, params[0]!, query.get("lang") === "ar" ? "ar" : "en"); return new RawResponse(200, { "content-type": o.contentType, "content-security-policy": DOC_CSP }, o.body); });
  add("POST", "/v1/followups/:id/close", ({ p, params, body }) => app.closeFollowup(p, params[0]!, body ?? {}));
  add("POST", "/v1/admin/organizations", ({ p, body }) => app.provisionOrganization(p, body));
  add("POST", "/v1/branches", ({ p, body }) => app.addBranch(p, body));
  add("POST", "/v1/departments", ({ p, body }) => app.addDepartment(p, body));
  add("POST", "/v1/services", ({ p, body }) => app.addService(p, body));
  add("POST", "/v1/equipment", ({ p, body }) => app.addEquipment(p, body));
  add("POST", "/v1/equipment/:id/breakdown", ({ p, params, body }) => app.reportBreakdown(p, params[0]!, B(body, "reason")));
  add("PUT", "/v1/config/:key", ({ p, params, body }) => app.setConfig(p, params[0] as any, body.value, body.reason));
  add("POST", "/v1/config/:key/rollback", ({ p, params, body }) => app.rollbackConfig(p, params[0] as any, body.toVersion, body.reason));
  add("GET", "/v1/config/:key/history", ({ p, params }) => app.configHistory(p, params[0] as any));
  add("POST", "/v1/mode", ({ p, body }) => app.operatingMode(p, body));
  add("PUT", "/v1/branches/:id/licences", ({ p, params, body }) => app.setBranchLicences(p, params[0]!, body ?? {}));
  add("PUT", "/v1/marketplace/:level/:id", ({ p, params, body }) => app.setMarketplaceSwitch(p, params[0] as any, params[1]!, body.enabled, body.reason));
  // Mode B: Connect to Kiorly (shared ADR-040 intake; kind RADIOLOGY)
  add("GET", "/v1/kiorly-connect", ({ p }) => app.kiorlyConnectGet(p));
  add("GET", "/v1/kiorex-connect", ({ p }) => app.kiorlyConnectGet(p));  // legacy path, kept so an older web build keeps working
  add("POST", "/v1/kiorly-connect/terms", ({ p, body }) => app.kiorlyConnectAcceptTerms(p, String(body?.version ?? "")));
  add("POST", "/v1/kiorex-connect/terms", ({ p, body }) => app.kiorlyConnectAcceptTerms(p, String(body?.version ?? "")));  // legacy path, kept so an older web build keeps working
  add("PUT", "/v1/kiorly-connect/payout", ({ p, body }) => app.kiorlyConnectSetPayout(p, body?.label));
  add("PUT", "/v1/kiorex-connect/payout", ({ p, body }) => app.kiorlyConnectSetPayout(p, body?.label));  // legacy path, kept so an older web build keeps working
  add("POST", "/v1/kiorly-connect/request", ({ p, body }) => app.kiorlyConnectRequest(p, { enrolmentCode: body?.enrolmentCode, contactEmail: body?.contactEmail }));
  add("POST", "/v1/kiorex-connect/request", ({ p, body }) => app.kiorlyConnectRequest(p, { enrolmentCode: body?.enrolmentCode, contactEmail: body?.contactEmail }));  // legacy path, kept so an older web build keeps working
  add("POST", "/v1/patients/identity/match", ({ p, body }) => app.matchPatients(p, body));
  add("POST", "/v1/patients/identity/passport/redeem", ({ p, body }) => app.passportRedeem(p, String(body?.token ?? ""), body?.requestedFields));
  add("GET", "/v1/patients/identity/passport/approvals/:id", ({ p, params }) => app.passportApproval(p, decodeURIComponent(params[0]!)));
  add("POST", "/v1/patients/identity/passport/confirm", ({ p, body }) => app.passportConfirm(p, body));
  add("POST", "/v1/patients", ({ p, body }) => app.registerPatient(p, body));
  add("POST", "/v1/referrals", ({ p, body }) => app.issueDigitalReferral(p, body));
  add("POST", "/v1/referrals/paper", ({ p, body }) => app.receivePaper(p, body));
  add("POST", "/v1/referrals/claim", ({ p, body }) => app.claim(p, body));
  add("POST", "/v1/referrals/:id/confirm", ({ p, params, body }) => app.confirmPaper(p, params[0]!, body.method));
  add("POST", "/v1/referrals/:id/cancel", ({ p, params, body }) => app.cancelDigitalReferral(p, params[0]!, body.reason));
  add("POST", "/v1/referrals/:id/amend", ({ p, params, body }) => app.amendDigitalReferral(p, params[0]!, body.changes, body.reason));
  add("POST", "/v1/bookings", ({ p, body, headers }) => app.createBooking(p, { ...body, bookingId: body.bookingId ?? (headers["idempotency-key"] as string | undefined) }));
  add("POST", "/v1/bookings/:id/reschedule", ({ p, params, body, headers }) => app.reschedule(p, params[0]!, body, (headers["idempotency-key"] as string) ?? `${params[0]}:resched:${body?.newBookingId}`));
  // WS5 Kiorly Pay (flag radiology.kiorly_pay): start a deposit or full payment, list, refund; the signed product callback (no session)
  add("POST", "/v1/bookings/:id/online-payments", ({ p, params, body }) => app.onlinePaymentStart(p, params[0]!, body ?? {}));
  add("GET", "/v1/bookings/:id/online-payments", ({ p, params }) => app.onlinePaymentList(p, params[0]!));
  add("POST", "/v1/bookings/:id/online-payments/:intentId/refunds", ({ p, params, body }) => app.onlineRefund(p, params[0]!, params[1]!, body ?? {}));
  add("POST", "/v1/pay/callbacks", ({ raw, headers }) => app.payCallback(raw, headers as Record<string, string | string[] | undefined>), false);
  add("POST", "/v1/bookings/:id/pay", ({ p, params, body, headers }) => app.pay(p, params[0]!, body.how, (headers["idempotency-key"] as string) ?? `${params[0]}:pay`));
  add("POST", "/v1/bookings/:id/:event", ({ p, params, headers }) => app.bookingEvent(p, params[0]!, params[1]!.replace(/-/g, "_") as any, (headers["idempotency-key"] as string) ?? `${params[0]}:${params[1]}`));
  add("POST", "/v1/exams", ({ p, body }) => app.createExam(p, body.bookingId));
  add("POST", "/v1/exams/:id/identity", ({ p, params, body }) => app.confirmIdentity(p, params[0]!, body.proof));
  add("POST", "/v1/exams/:id/screen", ({ p, params, body }) => app.screen(p, params[0]!, body.answers, body.decision, body.contrast));
  add("POST", "/v1/exams/:id/schedule", ({ p, params, body }) => app.scheduleOnEquipment(p, params[0]!, body.equipmentId));
  add("POST", "/v1/exams/:id/start", ({ p, params }) => app.startExam(p, params[0]!));
  add("POST", "/v1/exams/:id/acquisition", ({ p, params, body }) => app.completeAcquisition(p, params[0]!, body.outcome));
  add("POST", "/v1/exams/:id/qc", ({ p, params, body }) => app.qualityControl(p, params[0]!, !!body.pass));
  add("POST", "/v1/exams/:id/retry-transfer", ({ p, params }) => app.retryTransfer(p, params[0]!));
  add("POST", "/v1/exams/:id/upload", ({ p, params, body }) => app.manualUpload(p, params[0]!, { bytes: Buffer.from(body.base64, "base64"), declaredSha256: body.sha256 }));
  add("POST", "/v1/exams/:id/image-access", ({ p, params }) => app.issueImageAccess(p, params[0]!));
  add("POST", "/v1/exams/:id/report", ({ p, params, body }) => app.assignReport(p, params[0]!, body.radiologistId));
  add("PUT", "/v1/reports/:id/draft", ({ p, params, body }) => app.saveReportDraft(p, params[0]!, body.content, !!body.aiAssisted));
  add("POST", "/v1/reports/:id/sign", ({ p, params }) => app.signReport(p, params[0]!));
  add("POST", "/v1/reports/:id/release", ({ p, params }) => app.releaseReport(p, params[0]!));
  add("POST", "/v1/reports/:id/amend", ({ p, params, body }) => app.amendReport(p, params[0]!, body.kind, body.reason));
  add("GET", "/v1/reports/:id", ({ p, params }) => app.getReport(p, params[0]!));
  add("POST", "/v1/reports/:id/critical", ({ p, params, body }) => app.raiseCritical(p, params[0]!, body));
  add("POST", "/v1/critical/:id/acknowledge", ({ p, params }) => app.acknowledgeCritical(p, params[0]!));
  add("GET", "/v1/worklists/:kind", ({ p, params }) => app.worklist(p, params[0]!.toUpperCase() as any));
  add("GET", "/v1/exams/:id/reading-assignment-proposal", ({ p, params }) => app.readingAssignmentProposal(p, params[0]!));
  add("GET", "/v1/me/reports", ({ p }) => app.patientReports(p));
  // ---- RIS completion: templates, peer review, sealed documents, sharing, patient app, billing, modality, KPIs, notifications, onboarding
  add("GET", "/v1/templates", ({ p, query }) => app.listTemplates(p, query.get("modality") ?? undefined));
  add("POST", "/v1/templates", ({ p, body }) => app.createTemplate(p, body));
  add("PUT", "/v1/templates/:id", ({ p, params, body }) => app.updateTemplate(p, params[0]!, body));
  add("POST", "/v1/reports/:id/apply-template", ({ p, params, body }) => app.applyTemplate(p, params[0]!, String(body?.templateId ?? "")));
  add("POST", "/v1/reports/:id/confirm-ai", ({ p, params }) => app.confirmAi(p, params[0]!));
  add("POST", "/v1/reports/:id/submit-review", ({ p, params }) => app.submitReportForReview(p, params[0]!));
  add("POST", "/v1/reports/:id/review", ({ p, params, body }) => app.reviewReport(p, params[0]!, body?.decision, String(body?.comment ?? "")));
  add("POST", "/v1/reports/:id/reassign", ({ p, params, body }) => app.reassignReport(p, params[0]!, String(body?.radiologistId ?? ""), String(body?.reason ?? "")));
  add("GET", "/v1/reviews/queue", ({ p }) => app.peerReviewQueue(p));
  add("GET", "/v1/reports/:id/document", async ({ p, params, query }) => {
    const fmt = query.get("format") ?? "json";
    if (fmt === "json") return app.sealedDocumentJson(p, params[0]!);
    const o = await app.sealedDocument(p, params[0]!, fmt === "pdf" ? "pdf" : "html");
    return new RawResponse(200, { "content-type": o.contentType, "content-security-policy": DOC_CSP, "content-disposition": `inline; filename="report.${fmt === "pdf" ? "pdf" : "html"}"` }, o.body);
  });
  add("GET", "/v1/reports/:id/shares", ({ p, params }) => app.listShares(p, params[0]!));
  add("POST", "/v1/reports/:id/shares", ({ p, params, body }) => app.createShare(p, params[0]!, body));
  add("POST", "/v1/shares/:id/revoke", ({ p, params }) => app.revokeShare(p, params[0]!));
  add("GET", "/v1/bookings/:id/prep", ({ p, params }) => app.bookingPrep(p, params[0]!));
  add("GET", "/v1/me/bookings/:id/prep", ({ p, params }) => app.patientBookingPrep(p, params[0]!));
  // S02 waitlist, S07 follow-up reminders, S08 feedback; messaging consent
  add("PUT", "/v1/patients/:key/messaging-consent", ({ p, params, body }) => app.setMessagingConsent(p, params[0]!, body ?? {}));
  add("PUT", "/v1/me/messaging-consent", ({ p, body }) => app.myMessagingConsent(p, body ?? {}));
  add("GET", "/v1/waitlist", ({ p, query }) => app.listWaitlist(p, { state: query.get("state") ?? undefined }));
  add("POST", "/v1/waitlist", ({ p, body }) => app.addToWaitlist(p, body ?? {}));
  add("POST", "/v1/waitlist/:id/remove", ({ p, params, body }) => app.removeFromWaitlist(p, params[0]!, body ?? {}));
  add("POST", "/v1/waitlist/offers", ({ p, body }) => app.offerSlot(p, body ?? {}));
  add("POST", "/v1/waitlist/offers/:id/answer", ({ p, params, body }) => app.answerSlotOffer(p, params[0]!, body ?? {}));
  add("GET", "/v1/me/offers", ({ p }) => app.myOffers(p));
  add("POST", "/v1/me/offers/:id/answer", ({ p, params, body }) => app.answerSlotOffer(p, params[0]!, body ?? {}));
  add("GET", "/v1/recalls/due", ({ p }) => app.recallDueList(p));
  add("GET", "/v1/recalls/stats", ({ p }) => app.recallStats(p));
  add("GET", "/v1/feedback/survey", () => Promise.resolve(app.feedbackSurvey()));
  add("GET", "/v1/feedback", ({ p }) => app.feedbackSummary(p));
  add("GET", "/v1/terminology/search", ({ p, query }) => app.searchCodes(p, { text: query.get("q") ?? "", lang: query.get("lang") ?? undefined, system: query.get("system") ?? undefined }));
  add("GET", "/v1/terminology/modalities/:id", ({ p, params }) => app.modalityCode(p, params[0]!));
  add("GET", "/v1/reviews", ({ p, query }) => app.centreReviews(p, { page: query.get("page") ?? undefined, unreplied: query.get("unreplied") ?? undefined }));
  add("PUT", "/v1/reviews/:id/reply", ({ p, params, body }) => app.replyToCentreReview(p, params[0]!, body ?? {}));
  add("POST", "/v1/bookings/:id/feedback", ({ p, params, body }) => app.staffFeedback(p, params[0]!, body ?? {}));
  add("POST", "/v1/me/bookings/:id/feedback", ({ p, params, body }) => app.myFeedback(p, params[0]!, body ?? {}));
  add("POST", "/v1/complaints/:id/move", ({ p, params, body }) => app.moveComplaint(p, params[0]!, body ?? {}));
  // R04 protocolling, R03 dose
  add("GET", "/v1/protocols/worklist", ({ p }) => app.protocolWorklist(p));
  add("GET", "/v1/exams/:id/protocol", ({ p, params }) => app.examProtocol(p, params[0]!));
  add("PUT", "/v1/exams/:id/protocol", ({ p, params, body }) => app.setProtocol(p, params[0]!, body ?? {}));
  add("POST", "/v1/gateway/dose", ({ p, body }) => app.recordGatewayDose(p, body ?? {}));
  add("POST", "/v1/exams/:id/dose", ({ p, params, body }) => app.recordDose(p, params[0]!, body ?? {}));
  add("GET", "/v1/dose/alerts", ({ p, query }) => app.doseAlerts(p, { state: query.get("state") ?? undefined }));
  add("POST", "/v1/dose/alerts/:id/review", ({ p, params, body }) => app.reviewDoseAlert(p, params[0]!, body ?? {}));
  add("GET", "/v1/patients/:key/dose", ({ p, params, query }) => app.patientDose(p, params[0]!, query.get("months") ? Number(query.get("months")) : undefined));
  // S11 equipment register, maintenance, downtime
  add("GET", "/v1/equipment/board", ({ p }) => app.equipmentBoard(p));
  add("PUT", "/v1/equipment/:id/asset", ({ p, params, body }) => app.setEquipmentAsset(p, params[0]!, body ?? {}));
  add("POST", "/v1/equipment/:id/maintenance", ({ p, params, body }) => app.recordEquipmentMaintenance(p, params[0]!, body ?? {}));
  add("POST", "/v1/equipment/:id/downtime", ({ p, params, body }) => app.openEquipmentDowntime(p, params[0]!, body ?? {}));
  add("POST", "/v1/equipment/downtime/:id/close", ({ p, params }) => app.closeEquipmentDowntime(p, params[0]!));
  // R06 outside imaging import
  add("POST", "/v1/outside-imports", ({ p, body }) => app.startOutsideImport(p, body ?? {}));
  add("POST", "/v1/outside-imports/:id/instances", ({ p, params, body }) => app.addOutsideInstances(p, params[0]!, body ?? {}));
  add("POST", "/v1/outside-imports/:id/finish", ({ p, params, body }) => app.finishOutsideImport(p, params[0]!, body ?? {}));
  add("GET", "/v1/outside-imports/pending", ({ p }) => app.pendingUploads(p));
  add("POST", "/v1/outside-imports/:id/review", ({ p, params, body }) => app.reviewUpload(p, params[0]!, body ?? {}));
  add("POST", "/v1/me/outside-imports", ({ p, body }) => app.patientStartUpload(p, body ?? {}));
  add("POST", "/v1/me/outside-imports/:id/instances", ({ p, params, body }) => app.patientAddUpload(p, params[0]!, body ?? {}));
  add("POST", "/v1/me/outside-imports/:id/finish", ({ p, params }) => app.patientFinishUpload(p, params[0]!));
  add("POST", "/v1/referrer/referrals/:id/outside-imports", ({ p, params, body }) => app.referrerStartUpload(p, params[0]!, body ?? {}));
  add("POST", "/v1/referrer/outside-imports/:id/instances", ({ p, params, body }) => app.referrerAddUpload(p, params[0]!, body ?? {}));
  add("POST", "/v1/referrer/outside-imports/:id/finish", ({ p, params }) => app.referrerFinishUpload(p, params[0]!));
  add("GET", "/v1/patients/:key/outside-studies", ({ p, params }) => app.patientOutsideStudies(p, params[0]!));
  add("GET", "/v1/me/reports/list", ({ p }) => app.patientReportList(p));
  add("GET", "/v1/me/reports/:id", ({ p, params }) => app.patientReport(p, params[0]!));
  add("GET", "/v1/me/reports/:id/document", async ({ p, params }) => { const o = await app.patientDocument(p, params[0]!); return new RawResponse(200, { "content-type": o.contentType, "content-security-policy": DOC_CSP }, o.body); });
  add("POST", "/v1/me/reports/:id/images", ({ p, params }) => app.patientImageAccess(p, params[0]!));
  add("POST", "/v1/me/reports/:id/share", ({ p, params, body }) => app.patientShare(p, params[0]!, body));
  add("GET", "/v1/billing/charges", ({ p, query }) => app.listCharges(p, query.get("status") ?? undefined));
  add("POST", "/v1/billing/charges/:id/void", ({ p, params, body }) => app.voidCharge(p, params[0]!, String(body?.reason ?? "")));
  add("POST", "/v1/billing/invoices", ({ p, body }) => app.issueInvoice(p, String(body?.bookingId ?? "")));
  add("GET", "/v1/billing/invoices", ({ p }) => app.listInvoices(p));
  // S03 digital forms (KVF forms: centre wording, legal-review gate for signed forms, versioned submissions)
  add("GET", "/v1/forms", ({ p }) => app.listForms(p));
  add("POST", "/v1/forms", ({ p, body }) => app.saveFormDraft(p, body ?? {}));
  add("POST", "/v1/forms/:ref/publish", ({ p, params, body }) => app.publishForm(p, params[0]!, body ?? {}));
  add("POST", "/v1/forms/:ref/retire", ({ p, params }) => app.retireForm(p, params[0]!));
  add("POST", "/v1/forms/:ref/submissions", ({ p, params, body }) => app.submitFormFor(p, params[0]!, body ?? {}));
  add("GET", "/v1/patients/:key/forms", ({ p, params, query }) => app.patientForms(p, params[0]!, query.get("form") ?? undefined));
  // S10 consumables (engines inventoryCore: FEFO, never expired or quarantined, kits, reorder)
  add("POST", "/v1/stock/items", ({ p, body }) => app.defineStockItem(p, body ?? {}));
  add("POST", "/v1/stock/receive", ({ p, body }) => app.receiveStock(p, body ?? {}));
  add("POST", "/v1/stock/consume", ({ p, body }) => app.consumeStock(p, body ?? {}));
  add("POST", "/v1/exams/:id/consume-kit", ({ p, params, body }) => app.consumeKitForExam(p, params[0]!, body?.locationRef));
  add("POST", "/v1/stock/lots/:id/state", ({ p, params, body }) => app.setLotState(p, params[0]!, body?.state, body?.reason));
  add("POST", "/v1/stock/lots/:id/adjust", ({ p, params, body }) => app.adjustStock(p, params[0]!, body ?? {}));
  add("GET", "/v1/stock", ({ p, query }) => app.stockOverview(p, { nearDays: Number(query.get("nearDays") ?? 60) }));
  add("POST", "/v1/stock/expire", ({ p }) => app.stockOverview(p, { expire: true }));
  add("GET", "/v1/stock/usage", ({ p, query }) => app.stockUsage(p, query.get("from") ?? "", query.get("to") ?? ""));
  // S06 insurance (MANUAL or MOCK payers; claim rules from the engine)
  add("GET", "/v1/insurance/payers", ({ p }) => app.listPayers(p));
  add("POST", "/v1/insurance/payers", ({ p, body }) => app.upsertPayer(p, body ?? {}));
  add("PUT", "/v1/insurance/payers/:ref/prices", ({ p, params, body }) => app.setPriceList(p, params[0]!, body ?? {}));
  add("GET", "/v1/insurance/quote", ({ p, query }) => app.insuranceQuote(p, { payerRef: query.get("payerRef") ?? "", planRef: query.get("planRef") ?? undefined, serviceId: query.get("serviceId") ?? "", on: query.get("on") ?? undefined }));
  add("POST", "/v1/insurance/eligibility", ({ p, body }) => app.checkEligibility(p, body ?? {}));
  add("POST", "/v1/insurance/preauths", ({ p, body }) => app.createPreauth(p, body ?? {}));
  add("POST", "/v1/insurance/preauths/:id/move", ({ p, params, body }) => app.movePreauthorisation(p, params[0]!, body ?? {}));
  add("GET", "/v1/insurance/queues", ({ p }) => app.insuranceQueues(p));
  add("GET", "/v1/insurance/claims", ({ p, query }) => app.listClaims(p, { status: query.get("status") ?? undefined }));
  add("POST", "/v1/insurance/claims", ({ p, body }) => app.createClaim(p, body ?? {}));
  add("GET", "/v1/insurance/claims/:id/appeals", ({ p, params }) => app.claimAppeals(p, params[0]!));
  add("POST", "/v1/insurance/claims/:id/appeals", ({ p, params, body }) => app.fileAppeal(p, params[0]!, body ?? {}));
  add("POST", "/v1/insurance/appeals/:id/decide", ({ p, params, body }) => app.decideAppeal(p, params[0]!, body ?? {}));
  add("POST", "/v1/insurance/claims/:id/:action", ({ p, params, body }) => app.claimAction(p, params[0]!, params[1]!, body ?? {}));
  // S19 data protection (requests, export, erasure plan, legal holds, retention review)
  add("GET", "/v1/data-requests", ({ p }) => app.listDataRequests(p));
  add("POST", "/v1/data-requests", ({ p, body }) => app.receiveDataRequest(p, body ?? {}));
  add("POST", "/v1/data-requests/:id/move", ({ p, params, body }) => app.moveDataRequest(p, params[0]!, body ?? {}));
  add("GET", "/v1/data-requests/:id/export", ({ p, params }) => app.dataRequestExport(p, params[0]!));
  add("GET", "/v1/data-requests/:id/erasure-plan", ({ p, params }) => app.erasurePlanFor(p, params[0]!));
  add("POST", "/v1/legal-holds", ({ p, body }) => app.placeLegalHold(p, body ?? {}));
  add("POST", "/v1/legal-holds/:id/release", ({ p, params }) => app.releaseLegalHold(p, params[0]!));
  add("GET", "/v1/retention/review", ({ p }) => app.retentionReview(p));
  // S09 / R10 analytics (KVF reporting definitions; numerator and denominator on every KPI)
  add("GET", "/v1/analytics/kpis", ({ p, query }) => app.analyticsKpis(p, { from: query.get("from") ?? "", to: query.get("to") ?? "", by: query.get("by") ?? undefined }));
  add("GET", "/v1/analytics/kpis.csv", async ({ p, query }) => new RawResponse(200, { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="kpis.csv"' }, Buffer.from(await app.analyticsCsv(p, { from: query.get("from") ?? "", to: query.get("to") ?? "", by: query.get("by") ?? undefined }))));
  add("GET", "/v1/analytics/turnaround", ({ p, query }) => app.turnaround(p, { from: query.get("from") ?? "", to: query.get("to") ?? "" }));
  add("GET", "/v1/finance/profitability", ({ p, query }) => app.financeProfitability(p, { by: query.get("by") ?? undefined, from: query.get("from") ?? undefined, to: query.get("to") ?? undefined }));
  add("GET", "/v1/finance/intelligence", ({ p, query }) => app.financeIntelligence(p, { from: query.get("from") ?? undefined, to: query.get("to") ?? undefined }));
  add("GET", "/v1/finance/intelligence/:metric", ({ p, params, query }) => app.financeDrilldown(p, params[0]!, { from: query.get("from") ?? undefined, to: query.get("to") ?? undefined }));
  add("GET", "/v1/command-center", ({ p }) => app.commandCenter(p));
  add("PUT", "/v1/accounting/cutover", ({ p, body }) => app.setCutover(p, body));
  add("GET", "/v1/accounting/journal", ({ p, query }) => app.accountingJournal(p, { month: query.get("month") ?? undefined }));
  add("POST", "/v1/bookings/:id/refund-requests", ({ p, params, body }) => app.requestRefund(p, params[0]!, body));
  add("GET", "/v1/refund-requests", ({ p }) => app.openRefundRequests(p));
  add("POST", "/v1/refund-requests/:id/approve", ({ p, params }) => app.approveRefund(p, params[0]!));
  add("PUT", "/v1/command-center/layout", ({ p, body }) => app.saveCommandCenterLayout(p, body));
  // shared Financial Intelligence and Action Center (@kiorly/engines), launch-locked OFF
  add("GET", "/v1/fi/command-center", ({ p, query }) => app.fiCommandCenter(p, { from: query.get("from") ?? undefined, to: query.get("to") ?? undefined, branch: query.get("branch") ?? undefined, locale: query.get("locale") ?? undefined, currency: query.get("currency") ?? undefined }));
  add("GET", "/v1/fi/briefing", ({ p, query }) => app.fiBriefingPreview(p, { cadence: query.get("cadence") ?? undefined, branch: query.get("branch") ?? undefined, locale: query.get("locale") ?? undefined }));
  add("POST", "/v1/fi/simulate", ({ p, query, body }) => app.fiSimulate(p, { from: query.get("from") ?? undefined, to: query.get("to") ?? undefined, branch: query.get("branch") ?? undefined }, body as never));
  add("POST", "/v1/fi/refresh", ({ p, query }) => app.fiRefresh(p, { from: query.get("from") ?? undefined, to: query.get("to") ?? undefined, currency: query.get("currency") ?? undefined }));
  add("GET", "/v1/fi/actions", ({ p }) => app.fiActions(p));
  add("GET", "/v1/fi/actions/:id/events", ({ p, params }) => app.fiActionEvents(p, params[0]!));
  add("POST", "/v1/fi/actions/:id/commands", ({ p, params, body }) => app.fiActionCommand(p, params[0]!, body as never));
  add("GET", "/v1/billing/ledger", ({ p, query }) => app.accountantExport(p, { branchId: query.get("branchId") ?? undefined, month: query.get("month") ?? undefined }));
  add("GET", "/v1/billing/ledger.csv", async ({ p, query }) => new RawResponse(200, { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="ledger.csv"' }, Buffer.from(await app.accountantExportCsv(p, { branchId: query.get("branchId") ?? undefined, month: query.get("month") ?? undefined }))));
  add("GET", "/v1/billing/ledger.xlsx", async ({ p, query }) => new RawResponse(200, { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": 'attachment; filename="ledger.xlsx"' }, await app.accountantExportXlsx(p, { branchId: query.get("branchId") ?? undefined, month: query.get("month") ?? undefined })));
  // E33 subscription (commerce-kernel): the centre's plan, auto-renew, payment-method token, activation; Kiorly administrators set plan prices and force auto-renew
  // E20: the LOINC/RSNA Radiology Playbook from the Kiorly reference feed (status for staff; a manual sync for Kiorly administrators)
  add("GET", "/v1/reference/playbook", ({ p }) => app.playbookStatus(p));
  add("POST", "/v1/reference/playbook/sync", ({ p }) => app.playbookSync(p));
  add("GET", "/v1/subscription", ({ p }) => app.subscriptionView(p));
  add("GET", "/v1/subscription/impact", ({ p, query }) => app.subscriptionImpact(p, query.get("to") ?? undefined));
  add("POST", "/v1/subscription/auto-renew", ({ p, body }) => app.subscriptionAutoRenew(p, body ?? {}));
  add("POST", "/v1/subscription/payment-method", ({ p, body }) => app.subscriptionPaymentMethod(p, body ?? {}));
  add("POST", "/v1/subscription/activate", ({ p, body }) => app.subscriptionActivate(p, body ?? {}));
  add("POST", "/v1/admin/plan-prices", ({ p, body }) => app.setPlanPrice(p, body ?? {}));
  add("POST", "/v1/admin/organizations/:id/subscription/force-auto-renew", ({ p, params, body }) => app.subscriptionForceAutoRenew(p, params[0]!, body ?? {}));
  add("POST", "/v1/reconciliation/lines", ({ p, body }) => app.importStatementLines(p, body ?? {}));
  add("POST", "/v1/reconciliation/run", ({ p, body }) => app.reconcileRun(p, body ?? {}));
  add("GET", "/v1/reconciliation", ({ p, query }) => app.reconciliationStatus(p, { from: query.get("from") ?? undefined, to: query.get("to") ?? undefined }));
  add("POST", "/v1/reconciliation/settlements", ({ p, body }) => app.prepareSettlement(p, body ?? {}));
  add("POST", "/v1/reconciliation/settlements/:id/approve", ({ p, params }) => app.approveSettlement(p, params[0]!));
  add("POST", "/v1/reconciliation/settlements/:id/release", ({ p, params }) => app.releaseSettlement(p, params[0]!));
  add("GET", "/v1/billing/export", async ({ p }) => new RawResponse(200, { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="charges.csv"' }, Buffer.from(await app.exportChargesCsv(p))));
  add("PUT", "/v1/equipment/:id/dicom", ({ p, params, body }) => app.setAeTitle(p, params[0]!, String(body?.aeTitle ?? "")));
  add("GET", "/v1/modality-worklist", ({ p, query }) => app.modalityWorklist(p, query.get("equipmentId") ?? "", query.get("date") ?? ""));
  add("POST", "/v1/mpps", ({ p, body }) => app.applyMpps(p, body));
  add("GET", "/v1/gateway/listener-status", ({ p }) => app.gatewayListenerStatus(p)); // R07: the DICOM listener starts only when radiology.edge_gateway is on
  add("POST", "/v1/exams/:id/repeat", ({ p, params, body }) => app.repeatExam(p, params[0]!, String(body?.reason ?? "")));
  add("GET", "/v1/kpis", ({ p, query }) => app.kpis(p, query.get("from") ?? "", query.get("to") ?? ""));
  add("GET", "/v1/kpis/daily", ({ p, query }) => app.kpisDaily(p, query.get("days") ?? undefined)); // dashboard chart: exams per local day, this centre only
  add("GET", "/v1/notifications/status", ({ p }) => app.notificationStatus(p));
  add("GET", "/v1/exams/:id/detail", ({ p, params }) => app.examDetail(p, params[0]!));
  add("GET", "/v1/exams", ({ p, query }) => app.listExams(p, query.get("state") ?? undefined));
  add("GET", "/v1/bookings", ({ p, query }) => app.listBookings(p, query.get("date") ?? ""));
  add("GET", "/v1/critical", ({ p }) => app.listCritical(p));
  add("GET", "/v1/catalog", ({ p }) => app.catalog(p));
  add("POST", "/v1/admin/onboard", ({ p, body }) => app.onboardOrganization(p, body));
  add("GET", "/v1/me", ({ p }) => app.whoami(p));
  add("GET", "/v1/mobile/bootstrap", ({ p }) => app.mobileBootstrap(p));
  if (opts.devLogin) { // development and simulated mode only (main.ts); production signs in through Kiorly Passport OIDC
    add("GET", "/v1/auth/dev-orgs", async () => ({ orgs: await app.mobileDevOrgs() }), false);
    add("POST", "/v1/auth/dev-login", ({ body }) => app.mobileDevLogin(String(body?.orgSlug ?? ""), String(body?.role ?? "")), false);
  }
  add("GET", "/v1/schedule", ({ p, query }) => app.daySchedule(p, query.get("date") ?? ""));
  add("GET", "/v1/finance/summary", ({ p }) => app.financeSummary(p));
  add("GET", "/v1/ops/flag-cache", async ({ p }) => { if (p.role !== "KIORLY_ADMIN") throw new DomainError("FORBIDDEN", "platform operations only"); return activeFlagCache()?.meta() ?? { state: "UNMANAGED" }; });
  add("GET", "/v1/ops/slo", async ({ p }) => { if (p.role !== "KIORLY_ADMIN") throw new DomainError("FORBIDDEN", "platform operations only: the figures cover every tenant served by this process"); return sloReport(); });
  add("POST", "/v1/inbound/events", ({ p, body }) => app.deliverInbound(p, body));
  add("GET", "/v1/inbound/events", ({ p, query }) => app.listInbound(p, query.get("state") ?? undefined));
  add("POST", "/v1/inbound/events/replay", ({ p, body }) => app.replayInbound(p, body));
  add("GET", "/v1/referral-intake", ({ p, query }) => app.listReferralIntake(p, query.get("status") ?? undefined));
  add("POST", "/v1/referral-intake/accept", ({ p, body }) => app.acceptReferralIntake(p, body));
  add("GET", "/v1/outbound/events", ({ p, query }) => app.listOutbound(p, query.get("status") ?? undefined));
  add("POST", "/v1/outbound/events/replay", ({ p, body }) => app.replayOutbound(p, body));
  add("GET", "/v1/safety/screening-rules", ({ p }) => app.listScreeningRules(p));
  add("POST", "/v1/safety/screening-rules", ({ p, body }) => app.draftScreeningRule(p, body));
  add("POST", "/v1/safety/screening-rules/:id/versions/:v/approve", ({ p, params, body }) => app.approveScreeningRule(p, { ruleId: params[0], version: params[1], note: body?.note }));
  add("POST", "/v1/safety/screening-rules/:id/versions/:v/reject", ({ p, params, body }) => app.rejectScreeningRule(p, { ruleId: params[0], version: params[1], note: body?.note }));
  add("POST", "/v1/safety/screening-rules/:id/retire", ({ p, params, body }) => app.retireScreeningRule(p, { ruleId: params[0], reason: body?.reason }));
  add("POST", "/v1/queue/tickets", ({ p, body }) => app.queueJoin(p, body));
  add("POST", "/v1/queue/call-next", ({ p, body }) => app.queueCallNext(p, body));
  add("GET", "/v1/queue/board", ({ p, query }) => app.queueBoard(p, query.get("branchId") ?? ""));
  add("GET", "/v1/queue/tickets/:id", ({ p, params }) => app.queueTicket(p, params[0]!));
  add("POST", "/v1/queue/tickets/:id/:event", ({ p, params, body }) => app.queueEvent(p, params[0]!, params[1]!, typeof body?.expectedVersion === "number" ? body.expectedVersion : undefined));
  add("GET", "/v1/providers", ({ p }) => app.providerSettingsList(p));
  add("PUT", "/v1/providers/:family", ({ p, params, body }) => app.providerSettings(p, params[0]!, body ?? {}));
  add("GET", "/v1/exams/:id/provider/pacs-studies", ({ p, params }) => app.providerPacsStudies(p, params[0]!));
  add("POST", "/v1/bookings/:id/insurance/eligibility", ({ p, params, body }) => app.insuranceEligibility(p, params[0]!, body ?? {}));
  add("POST", "/v1/bookings/:id/insurance/claim", ({ p, params, body }) => app.insuranceClaim(p, params[0]!, body ?? {}));
  add("POST", "/v1/push/devices", ({ p, body }) => app.registerPushDevice(p, body ?? {}));
  add("GET", "/v1/audit", ({ p }) => app.auditTrail(p));
  add("GET", "/v1/audit/chain", ({ p }) => app.auditChainVerify(p));
  add("POST", "/v1/audit/chain/seal", ({ p }) => app.auditChainSeal(p));
  // PACS (DICOMweb) and Google Drive integrations (feature-flagged per organisation, audited)
  add("PUT", "/v1/integrations/secrets/:name", ({ p, params, body }) => app.putSecret(p, params[0]!, String(body?.value ?? "")));
  add("DELETE", "/v1/integrations/secrets/:name", ({ p, params }) => app.deleteSecret(p, params[0]!));
  add("GET", "/v1/integrations/secrets", ({ p }) => app.listSecrets(p));
  add("GET", "/v1/integrations/pacs", ({ p }) => app.getPacsConnection(p));
  add("PUT", "/v1/integrations/pacs", ({ p, body }) => app.setPacsConnection(p, body));
  add("POST", "/v1/integrations/pacs/test", ({ p }) => app.testPacsConnection(p));
  add("POST", "/v1/integrations/pacs/disable", ({ p, body }) => app.disablePacsConnection(p, body?.reason));
  add("GET", "/v1/integrations/pacs/attachments", ({ p }) => app.listPacsAttachments(p));
  add("POST", "/v1/integrations/pacs/attachments/:id/:version/retry", ({ p, params }) => app.retryPacsAttachment(p, decodeURIComponent(params[0]!), Number(params[1])));
  add("GET", "/v1/exams/:id/study", ({ p, params }) => app.studyLink(p, params[0]!));
  add("GET", "/v1/studies/holds", ({ p }) => app.heldStudies(p));
  add("GET", "/v1/studies/unmatched", ({ p, query }) => app.unmatchedStudies(p, { date: query.get("date") ?? undefined }));
  add("GET", "/v1/exams/:id/study/candidates", ({ p, params }) => app.studyCandidates(p, params[0]!));
  add("POST", "/v1/exams/:id/study/reject", ({ p, params, body }) => app.rejectStudy(p, params[0]!, body as never));
  add("POST", "/v1/exams/:id/pacs/sync", ({ p, params }) => app.syncStudy(p, params[0]!));
  add("POST", "/v1/exams/:id/viewer-launch", ({ p, params }) => app.viewerLaunch(p, params[0]!));
  add("POST", "/v1/reports/:id/attach-to-pacs", ({ p, params }) => app.attachReportToPacs(p, params[0]!));
  add("GET", "/v1/dicomweb/(.+)", ({ params, query, headers }) => app.proxyDicomweb(headers.authorization?.replace(/^Bearer /, ""), "GET", "/" + params[0]!, query, typeof headers.accept === "string" ? headers.accept : undefined), false);
  add("GET", "/v1/integrations/drive", ({ p }) => app.driveStatus(p));
  add("POST", "/v1/integrations/drive/connect", ({ p, body }) => app.driveConnectStart(p, body));
  add("GET", "/v1/integrations/drive/callback", async ({ query }) => {
    try { await app.driveConnectCallback({ code: query.get("code") ?? undefined, state: query.get("state") ?? undefined, error: query.get("error") ?? undefined }); return new RawResponse(302, { location: "/app/?drive=connected" }, Buffer.alloc(0)); }
    catch (e) { return new RawResponse(302, { location: `/app/?drive=error&code=${encodeURIComponent(e instanceof DomainError ? e.code : "INTERNAL")}` }, Buffer.alloc(0)); }
  }, false);
  add("POST", "/v1/integrations/drive/disable", ({ p, body }) => app.driveDisable(p, body?.reason));
  add("PUT", "/v1/integrations/drive/settings", ({ p, body }) => app.driveSettings(p, body ?? {}));
  add("GET", "/v1/integrations/drive/exports", ({ p }) => app.driveListExports(p));
  add("POST", "/v1/integrations/drive/exports/:id/retry", ({ p, params }) => app.driveRetryExport(p, params[0]!));
  add("POST", "/v1/reports/:id/drive-export", ({ p, params }) => app.driveExportReport(p, params[0]!));
  add("POST", "/v1/exams/:id/drive-export", ({ p, params }) => app.driveExportStudy(p, params[0]!));
  // GA: self-serve sign-up of a new centre (Lite; the owner is invited by phone and signs in with Kiorly Passport); a few per address per hour
  add("POST", "/v1/public/signup", async ({ body, headers }) => {
    if (!signupLimiter.allow(`su:${String(headers["x-forwarded-for"] ?? "local")}`)) throw new DomainError("RATE_LIMITED", "too many sign-ups from this address, try again later");
    return app.signupCentre(body ?? {});
  }, false);
  // the organisation's effective feature switches, so the web and staff apps hide what is off instead of failing
  add("GET", "/v1/features", ({ p }) => app.features(p));
  // public: uniform answer, rate limited
  add("POST", "/v1/public/verify", async ({ body, headers }) => {
    if (!limiter.allow(String(headers["x-forwarded-for"] ?? "local"))) throw new DomainError("RATE_LIMITED", "too many attempts");
    return app.verifyPublic(String(body?.reference ?? ""));
  }, false);
  add("POST", "/v1/public/report-verify", async ({ body, headers }) => {
    if (!limiter.allow(`rv:${String(headers["x-forwarded-for"] ?? "local")}`)) throw new DomainError("RATE_LIMITED", "too many attempts");
    return app.verifyReportPublic(String(body?.code ?? ""));
  }, false);
  add("POST", "/v1/bookings/:id/checkin-code", ({ p, params }) => app.issueCheckinCode(p, params[0]!));
  add("POST", "/v1/public/checkin", async ({ body, headers }) => {
    if (!limiter.allow(`ci:${String(headers["x-forwarded-for"] ?? "local")}`)) throw new DomainError("RATE_LIMITED", "too many attempts");
    return app.selfCheckin(String(body?.orgId ?? ""), String(body?.branchId ?? ""), String(body?.code ?? ""));
  }, false);
  add("POST", "/v1/referrals/:id/referrer-link", ({ p, params, body }) => app.issueReferrerPortalLink(p, params[0]!, body ?? {}));
  add("POST", "/v1/referrer-links/:id/revoke", ({ p, params }) => app.revokeReferrerPortalLink(p, params[0]!));
  add("POST", "/v1/public/referrer", async ({ body, headers }) => {
    if (!limiter.allow(`rf:${String(headers["x-forwarded-for"] ?? "local")}`)) throw new DomainError("RATE_LIMITED", "too many attempts");
    return body?.reportId ? app.referrerPortalReport(String(body?.orgId ?? ""), String(body?.linkId ?? ""), String(body?.secret ?? ""), String(body.reportId)) : app.openReferrerPortal(String(body?.orgId ?? ""), String(body?.linkId ?? ""), String(body?.secret ?? ""));
  }, false);
  // S21 referrer accounts: Passport sign-in for referring doctors, then their own consented referrals
  add("GET", "/v1/public/referrer/config", () => app.referrerConfig(), false);
  add("POST", "/v1/public/referrer/claim", async ({ body, headers }) => {
    if (!limiter.allow(`rc:${String(headers["x-forwarded-for"] ?? "local")}`)) throw new DomainError("RATE_LIMITED", "too many attempts");
    return app.claimReferrerAccount(String(body?.orgId ?? ""), String(body?.linkId ?? ""), String(body?.secret ?? ""), body ?? {});
  }, false);
  add("POST", "/v1/public/referrer/signin", async ({ body, headers }) => {
    if (!limiter.allow(`rs:${String(headers["x-forwarded-for"] ?? "local")}`)) throw new DomainError("RATE_LIMITED", "too many attempts");
    return app.referrerSignIn(String(body?.orgId ?? ""), body ?? {});
  }, false);
  add("GET", "/v1/referrer/referrals", ({ p }) => app.myReferrals(p));
  add("GET", "/v1/referrer/referrals/:id/reports/:rid", ({ p, params }) => app.myReferralReport(p, params[0]!, params[1]!));
  add("GET", "/v1/referrer-accounts", ({ p }) => app.listReferrerAccounts(p));
  add("POST", "/v1/referrer-accounts/:id/revoke", ({ p, params }) => app.revokeReferrerAccount(p, params[0]!));
  add("POST", "/v1/public/shares/open", async ({ body, headers }) => {
    if (!limiter.allow(`sh:${String(headers["x-forwarded-for"] ?? "local")}`)) throw new DomainError("RATE_LIMITED", "too many attempts");
    const o = await app.openShare(String(body?.token ?? ""), "json"); return JSON.parse(o.body.toString());
  }, false);
  // ADR-101 hub status callback: authenticated by the hub's signature over the raw body (no user token), de-duplicated on the event id
  add("POST", "/api/v1/webhooks/kiorex/communications", ({ raw, headers }) => app.receiveCommsStatus(raw, headers), false);
  // G-XP-01 partner API for Kiorly (contracts 1.35.0): no user token; each handler verifies the Passport client-credentials token itself. Errors use the contract shape {code, message}.
  const PARTNER_STATUS: Record<string, number> = { SLOT_TAKEN: 409, HOLD_EXPIRED: 409, HOLD_MISMATCH: 409, SLOT_NOT_BOOKABLE: 409, UNAUTHENTICATED: 401, FORBIDDEN_SCOPE: 403, FEATURE_DISABLED: 403, PARTNER_API_NOT_CONFIGURED: 503, NOT_FOUND: 404, SLOT_UNAVAILABLE: 409, REFERRAL_REQUIRED: 403, REFERRAL_NOT_VALID: 422, REFERRAL_WITHDRAWN: 409, PATIENT_NOT_LINKED: 409, MARKETPLACE_CLOSED: 409, NOT_CANCELLABLE: 409, INVALID_INPUT: 400 };
  const partner = (fn: (ctx: { body: any; params: string[]; query: URLSearchParams; auth: string | undefined }) => Promise<unknown>) => async ({ body, params, query, headers }: any) => {
    const json = (status: number, v: unknown) => new RawResponse(status, { "content-type": "application/json" }, Buffer.from(JSON.stringify(v)));
    try { const out = await fn({ body, params, query, auth: typeof headers.authorization === "string" ? headers.authorization : undefined }); return out && typeof out === "object" && "status" in out && "body" in out ? json((out as any).status, (out as any).body) : json(200, out); }
    catch (e) { const code = e instanceof DomainError && PARTNER_STATUS[e.code] ? e.code : e instanceof DomainError && e.code === "INVALID_TRANSITION" ? "NOT_CANCELLABLE" : e instanceof DomainError && ["INVALID_INPUT", "REFERRAL_NOT_VALID", "REFERRAL_WITHDRAWN", "MARKETPLACE_CLOSED", "SLOT_UNAVAILABLE"].includes(e.code) ? e.code : null;
      if (!code) { console.error(e); return json(500, { code: "INTERNAL", message: "unexpected error" }); }
      return json(PARTNER_STATUS[code] ?? 409, { code, message: (e as Error).message }); }
  };
  add("GET", "/partner/v1/handshake", partner(({ auth, query }) => app.partnerHandshake(auth, query.get("orgRef"))), false); // OB-29: Kiorly's live Passport ping
  add("GET", "/partner/v1/facilities", partner(({ auth }) => app.partnerListFacilities(auth)), false);
  add("GET", "/partner/v1/facilities/:id/services", partner(({ auth, params }) => app.partnerListServices(auth, params[0]!)), false);
  add("GET", "/partner/v1/facilities/:id/slots", partner(({ auth, params, query }) => app.partnerListSlots(auth, params[0]!, { serviceId: query.get("serviceId"), from: query.get("from"), to: query.get("to") })), false);
  add("POST", "/partner/v1/bookings", partner(({ auth, body }) => app.partnerBook(auth, body)), false);
  add("POST", "/partner/v1/holds", partner(({ auth, body }) => app.partnerHold(auth, body)), false); // S01
  add("POST", "/partner/v1/facilities/:id/holds/:hid/release", partner(({ auth, params }) => app.partnerReleaseHold(auth, params[0]!, params[1]!)), false);
  add("GET", "/partner/v1/bookings/:id", partner(({ auth, params }) => app.partnerBookingStatus(auth, params[0]!)), false);
  add("POST", "/partner/v1/bookings/:id/cancel", partner(({ auth, params }) => app.partnerCancel(auth, params[0]!)), false);
  add("POST", "/partner/v1/inbound/events", partner(({ auth, body }) => app.partnerRelayEvent(auth, body)), false);
  add("GET", "/partner/v1/patients/:ref/reports", partner(({ auth, params, query }) => app.partnerPatientReports(auth, params[0]!, query.get("facilityId"))), false);
  add("GET", "/partner/v1/patients/:ref/reports/:id", partner(({ auth, params, query }) => app.partnerPatientReport(auth, params[0]!, params[1]!, query.get("facilityId"))), false);
  // PASSPORT_SCALE_01 ps-09: staff side of the branded centre page (flag radiology.passport_portal_v1, launch-locked OFF; radiology.admin)
  add("GET", "/v1/passport-portal", ({ p }) => app.getPortal(p));
  add("PUT", "/v1/passport-portal", ({ p, body }) => app.upsertPortal(p, body ?? {}));
  add("POST", "/v1/passport-portal/publish", ({ p }) => app.setPortalStatus(p, "PUBLISHED"));
  add("POST", "/v1/passport-portal/unpublish", ({ p }) => app.setPortalStatus(p, "UNPUBLISHED"));
  // Public branded page. No login and no patient data. An unknown slug, a draft, an unpublished portal and a flag-OFF organisation get the SAME 404 (same bytes), never indexed.
  const portalLimiter = new RateLimiter(120, 60_000);
  const PAGE_CSP = (frameAncestors: string[]) => `default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; script-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors ${frameAncestors.length ? frameAncestors.join(" ") : "'none'"}`;
  const pageHeaders = (extra: Record<string, string>) => ({ "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", vary: "Accept-Language, Host", ...extra });
  add("GET", "/p/:slug", async ({ params, query, headers }) => {
    const locale = pickLocale(query.get("lang"), String(headers["accept-language"] ?? ""));
    if (!portalLimiter.allow(`pp:${String(headers["x-forwarded-for"] ?? "local")}`)) throw new DomainError("RATE_LIMITED", "too many attempts");
    let slug = ""; try { slug = decodeURIComponent(params[0]!).toLowerCase(); } catch { /* the same 404 */ }
    const hit = await app.publicPortal(slug);
    if (!hit) return new RawResponse(404, pageHeaders({ "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", "content-security-policy": PAGE_CSP([]) }), Buffer.from(renderNotFound(locale)));
    const host = String(headers.host ?? ""), proto = headers["x-forwarded-proto"] === "http" ? "http" : "https";
    const base = /^[a-z0-9.-]{1,100}(:\d{1,5})?$/i.test(host) ? `${host.startsWith("localhost") || host.startsWith("127.") ? "http" : proto}://${host}` : "https://localhost";
    return new RawResponse(200, pageHeaders({ "cache-control": "public, max-age=60", "x-robots-tag": "index, follow", "content-security-policy": PAGE_CSP(hit.widgetOrigins) }), Buffer.from(renderPortal(hit.portal, locale, publicQrUrl(base, hit.portal.slug, "qr"))));
  }, false);
  add("GET", "/v1/public/portal/:slug", async ({ params, headers }) => {
    if (!portalLimiter.allow(`pj:${String(headers["x-forwarded-for"] ?? "local")}`)) throw new DomainError("RATE_LIMITED", "too many attempts");
    let slug = ""; try { slug = decodeURIComponent(params[0]!).toLowerCase(); } catch { /* the same 404 */ }
    const hit = await app.publicPortal(slug);
    const h = { "content-type": "application/json", "x-robots-tag": hit ? "index, follow" : "noindex, nofollow", "cache-control": hit ? "public, max-age=60" : "no-store" };
    return hit ? new RawResponse(200, h, Buffer.from(JSON.stringify(hit.portal))) : new RawResponse(404, h, Buffer.from(JSON.stringify({ error: "NOT_FOUND" })));
  }, false);
  add("GET", "/healthz", async () => ({ ok: true }), false);
  add("GET", "/readyz", async () => { await app.ready(); return { ok: true }; }, false);
  add("GET", "/metrics", async ({ headers }) => {
    if (opts.metricsToken && headers.authorization !== `Bearer ${opts.metricsToken}`) throw new DomainError("UNAUTHENTICATED", "metrics token required");
    return new RawResponse(200, { "content-type": "text/plain; version=0.0.4" }, Buffer.from(await renderMetrics()));
  }, false);

  const send = (res: ServerResponse, code: number, payload: unknown) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(payload)); };
  const WEB = resolve(opts.webRoot ?? join(import.meta.dirname, "../../web/public"));
  const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".txt": "text/plain; charset=utf-8", ".woff2": "font/woff2", ".ttf": "font/ttf", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json" };
  /** Static UI: GET /app/* only, traversal-safe, strict CSP (no inline script, no third-party origins). */
  // The four-language contract (@kiorly/contracts/i18n) is served from the installed package, never copied into the web folder (same pattern as the shared staff design system).
  const I18N_DIR = resolve(fileURLToPath(new URL(".", import.meta.resolve("@kiorly/contracts/i18n"))));
  const I18N_FILES = /^kiorly-i18n\/(i18n\.js|chunk-[A-Z0-9]+\.js)$/;
  const serveStatic = async (pathname: string, res: ServerResponse) => {
    const rel = pathname === "/app" || pathname === "/app/" ? "index.html" : pathname.slice("/app/".length);
    const fromContract = I18N_FILES.test(rel);
    const base = fromContract ? I18N_DIR : WEB;
    const file = fromContract ? resolve(base, rel.slice("kiorly-i18n/".length)) : resolve(WEB, normalize(rel));
    if (!file.startsWith(base + "/") || !MIME[extname(file)]) return send(res, 404, { error: "NOT_FOUND" });
    try {
      const data = await readFile(file);
      res.writeHead(200, { "content-type": MIME[extname(file)]!, "cache-control": "no-store", "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", "x-content-type-options": "nosniff" });
      res.end(data);
    } catch { send(res, 404, { error: "NOT_FOUND" }); }
  };
  const server = createServer(async (req, res) => {
    const t0 = Date.now(); let counted = false;
    res.on("finish", () => { if (counted) stats.record(req.method ?? "GET", new URL(req.url ?? "/", "http://x").pathname, res.statusCode, Date.now() - t0); });
    try {
      const url = new URL(req.url ?? "/", "http://x");
      if (req.method === "GET" && (url.pathname === "/app" || url.pathname.startsWith("/app/"))) return await serveStatic(url.pathname, res);
      if (opts.identityEnabled === false && url.pathname.startsWith("/v1/patients/identity/")) return send(res, 503, { error: "IDENTITY_NOT_CONFIGURED", message: "patient identity is switched off until RM_IDENTITY_KEY is configured" });
      if (url.pathname.startsWith("/api/v1/marketplace/v1/")) {
        if (!opts.db) return send(res, 404, { error: "NOT_FOUND" });
        const partner = await handlePartnerMarketplaceRead(opts.db, { method: req.method ?? "GET", path: url.pathname, headers: req.headers, query: url.searchParams });
        if (partner) { bump(`${Math.floor(partner.status / 100)}xx`); return send(res, partner.status, partner.body); }
      }
      if (url.pathname.startsWith("/vertical/v1/")) { // contracts 1.57.0: signed over the raw bytes, answered in the contract's own error shape
        counted = true; const chunks: Buffer[] = []; let size = 0;
        for await (const ch of req) { size += (ch as Buffer).length; if (size > 2 * 1024 * 1024) return send(res, 413, { code: "TOO_LARGE", message: "body too large" }); chunks.push(ch as Buffer); }
        const out = await app.verticalRequest({ method: req.method ?? "GET", path: url.pathname.slice("/vertical/v1".length), query: url.searchParams, headers: req.headers, rawBody: Buffer.concat(chunks).toString() });
        bump(`${Math.floor(out.status / 100)}xx`); return send(res, out.status, out.body);
      }
      const route = routes.find((r) => r.method === req.method && r.re.test(url.pathname));
      if (!route) return send(res, 404, { error: "NOT_FOUND" });
      counted = !/^\/(healthz|readyz|metrics)$/.test(url.pathname); // probes and scrapes are not user traffic
      const chunks: Buffer[] = []; let size = 0;
      for await (const ch of req) { size += (ch as Buffer).length; if (size > 600 * 1024 * 1024) return send(res, 413, { error: "TOO_LARGE" }); chunks.push(ch as Buffer); }
      const raw = Buffer.concat(chunks).toString();
      const body = chunks.length ? JSON.parse(raw) : {};
      const p = route.auth ? tokens.verify(req.headers.authorization?.replace(/^Bearer /, "")) : (undefined as unknown as Principal);
      if (p?.role === "STAFF" && workspaceGateOn() && await staffWorkspaceStale(app, p, req.headers[WORKSPACE_HEADER])) throw new DomainError("WORKSPACE_STALE", "This workspace changed. Open it again from the workspace switcher.");
      const out = await route.h({ p, body, raw, params: route.re.exec(url.pathname)!.slice(1), query: url.searchParams, headers: req.headers });
      if (out instanceof RawResponse) { res.writeHead(out.status, { "cache-control": "no-store", ...out.headers }); return void res.end(out.body); }
      bump("2xx"); send(res, 200, out);
    } catch (e) {
      const code = e instanceof DomainError && e.code === "RATE_LIMITED" ? 429 : status(e);
      bump(`${Math.floor(code / 100)}xx`);
      // never leak internals; domain codes are safe, everything else is opaque
      send(res, code, e instanceof TypeError ? { error: "INVALID_INPUT", message: "the request body does not have the expected shape" } : e instanceof DomainError ? { error: e.code, message: e.message, ...((e as any).blockers ? { blockers: (e as any).blockers } : {}), ...((e as any).details ? (e as any).details : {}) } : { error: "INTERNAL" });
      if (code === 500) console.error(e);
    }
  });
  /** The registered routes, for contract tests (the tenant isolation sweep walks every one). */
  return Object.assign(server, { routeTable: routes.map((r) => ({ method: r.method, path: r.path, auth: r.auth })) });
}
