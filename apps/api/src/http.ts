import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { DomainError } from "@kiorly/radiology-domain";
import type { App } from "./app.ts";
import type { TokenService, Principal } from "./auth.ts";
import { RawResponse } from "./pacs-integration.ts";

const STATUS: Record<string, number> = {
  UNAUTHENTICATED: 401, FORBIDDEN: 403, DEPARTMENT_FORBIDDEN: 403, NOT_FOUND: 404, VERSION_CONFLICT: 409, SLOT_UNAVAILABLE: 409, DUPLICATE: 409, DUPLICATE_SUSPECTED: 409,
  ALREADY_CLAIMED: 409, INVALID_TRANSITION: 409, TERMINAL_STATE: 409, SIGNED_IMMUTABLE: 409, MARKETPLACE_CLOSED: 409, REFERRAL_NOT_VALID: 422, PACS_UNAVAILABLE: 503, UPLOAD_TYPE_REJECTED: 415, UPLOAD_SIZE: 413,
  PASSPORT_TOKEN_INVALID: 400, PASSPORT_TOKEN_EXPIRED: 410, PASSPORT_TOKEN_REPLAYED: 409, PASSPORT_TOKEN_REVOKED: 403, PASSPORT_WRONG_SCOPE: 403, PASSPORT_WRONG_PURPOSE: 403, PASSPORT_GRANT_REQUIRED: 403, PASSPORT_SUBJECT_UNAVAILABLE: 403,
  PASSPORT_APPROVAL_NOT_FOUND: 404, PASSPORT_DISABLED: 409, PASSPORT_NOT_AVAILABLE: 503, PASSPORT_RATE_LIMITED: 429, PASSPORT_UNREACHABLE: 503, PASSPORT_NOT_CONNECTED: 503, PASSPORT_REFUSED: 400, PASSPORT_REF_INVALID: 400, PASSPORT_REF_ALREADY_LINKED: 409,
  PACS_AUTH: 502, PACS_TIMEOUT: 504, PACS_TLS: 502, PACS_NOT_FOUND: 404, PACS_CONFIG: 422, FEATURE_DISABLED: 409, SECRETS_NOT_CONFIGURED: 503, SECRET_NOT_FOUND: 422, SECRET_REF_INVALID: 400, SECRET_VALUE_INVALID: 400,
  DRIVE_NOT_CONFIGURED: 503, DRIVE_NOT_CONNECTED: 409, CONSENT_REQUIRED: 400, OAUTH_STATE_INVALID: 400, OAUTH_STATE_EXPIRED: 410, DRIVE_CONSENT_DENIED: 403, NO_STUDY: 409, REPORT_NOT_RELEASED: 409, VIEWER_NOT_CONFIGURED: 409,
  DATE_INVALID: 400, DEV_ROLE_UNKNOWN: 400, PATIENT_LINKED_TO_OTHER_PASSPORT: 409, PATIENT_ALREADY_EXISTS: 409, DRAFT_REQUIRED: 400, PATIENT_KEY_REQUIRED: 400,
  NATIONAL_ID_INVALID: 400, NATIONAL_ID_NOT_CONFIGURED: 503, IDENTITY_NOT_CONFIGURED: 503, EXTERNAL_KEY_CONFLICT: 409, EXAM_PATIENT_MISMATCH: 409, STUDY_ASSOCIATION_MISMATCH: 409, STUDY_ASSOCIATED_WITH_OTHER_EXAM: 409,
};
const status = (e: unknown) => (e instanceof DomainError ? STATUS[e.code] ?? 422 : 500);

/** Fixed-window limiter for the unauthenticated verify endpoint (per client key). */
export class RateLimiter {
  private hits = new Map<string, { n: number; reset: number }>();
  private readonly max: number; private readonly windowMs: number;
  constructor(max: number, windowMs: number) { this.max = max; this.windowMs = windowMs; }
  allow(key: string, now = Date.now()): boolean { const h = this.hits.get(key); if (!h || h.reset <= now) { this.hits.set(key, { n: 1, reset: now + this.windowMs }); return true; } h.n++; return h.n <= this.max; }
}

type Handler = (ctx: { p: Principal; body: any; params: string[]; query: URLSearchParams; headers: IncomingMessage["headers"] }) => Promise<unknown>;
interface Route { method: string; re: RegExp; auth: boolean; h: Handler }

export function buildServer(app: App, tokens: TokenService, opts: { verifyLimiter?: RateLimiter; webRoot?: string; devLogin?: boolean; /** false = RM_IDENTITY_KEY missing in production: the identity routes answer 503 (safe boot). Default true. */ identityEnabled?: boolean } = {}): Server {
  const limiter = opts.verifyLimiter ?? new RateLimiter(30, 60_000);
  const routes: Route[] = [];
  const add = (method: string, path: string, h: Handler, auth = true) => routes.push({ method, re: new RegExp(`^${path.replace(/:[a-z]+/gi, "([^/]+)")}$`), auth, h });
  const B = (x: any, k: string) => x?.[k];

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
  add("PUT", "/v1/marketplace/:level/:id", ({ p, params, body }) => app.setMarketplaceSwitch(p, params[0] as any, params[1]!, body.enabled, body.reason));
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
  add("POST", "/v1/bookings/:id/pay", ({ p, params, body, headers }) => app.pay(p, params[0]!, body.how, (headers["idempotency-key"] as string) ?? `${params[0]}:pay`));
  add("POST", "/v1/bookings/:id/:event", ({ p, params, headers }) => app.bookingEvent(p, params[0]!, params[1]!.replace(/-/g, "_") as any, (headers["idempotency-key"] as string) ?? `${params[0]}:${params[1]}`));
  add("POST", "/v1/exams", ({ p, body }) => app.createExam(p, body.bookingId));
  add("POST", "/v1/exams/:id/identity", ({ p, params, body }) => app.confirmIdentity(p, params[0]!, body.proof));
  add("POST", "/v1/exams/:id/screen", ({ p, params, body }) => app.screen(p, params[0]!, body.answers, body.decision));
  add("POST", "/v1/exams/:id/schedule", ({ p, params, body }) => app.scheduleOnEquipment(p, params[0]!, body.equipmentId));
  add("POST", "/v1/exams/:id/start", ({ p, params }) => app.startExam(p, params[0]!));
  add("POST", "/v1/exams/:id/acquisition", ({ p, params, body }) => app.completeAcquisition(p, params[0]!, body.outcome));
  add("POST", "/v1/exams/:id/qc", ({ p, params, body }) => app.qualityControl(p, params[0]!, !!body.pass));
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
  add("GET", "/v1/me/reports", ({ p }) => app.patientReports(p));
  add("GET", "/v1/mobile/bootstrap", ({ p }) => app.mobileBootstrap(p));
  if (opts.devLogin) { // development and simulated mode only (main.ts); production signs in through Kiorex Passport OIDC
    add("GET", "/v1/auth/dev-orgs", async () => ({ orgs: await app.mobileDevOrgs() }), false);
    add("POST", "/v1/auth/dev-login", ({ body }) => app.mobileDevLogin(String(body?.orgSlug ?? ""), String(body?.role ?? "")), false);
  }
  add("GET", "/v1/schedule", ({ p, query }) => app.daySchedule(p, query.get("date") ?? ""));
  add("GET", "/v1/finance/summary", ({ p }) => app.financeSummary(p));
  add("GET", "/v1/audit", ({ p }) => app.auditTrail(p));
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
  // public: uniform answer, rate limited
  add("POST", "/v1/public/verify", async ({ body, headers }) => {
    if (!limiter.allow(String(headers["x-forwarded-for"] ?? "local"))) throw new DomainError("RATE_LIMITED", "too many attempts");
    return app.verifyPublic(String(body?.reference ?? ""));
  }, false);
  add("GET", "/healthz", async () => ({ ok: true }), false);

  const send = (res: ServerResponse, code: number, payload: unknown) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(payload)); };
  const WEB = resolve(opts.webRoot ?? join(import.meta.dirname, "../../web/public"));
  const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8" };
  /** Static UI: GET /app/* only, traversal-safe, strict CSP (no inline script, no third-party origins). */
  const serveStatic = async (pathname: string, res: ServerResponse) => {
    const rel = pathname === "/app" || pathname === "/app/" ? "index.html" : pathname.slice("/app/".length);
    const file = resolve(WEB, normalize(rel));
    if (!file.startsWith(WEB + "/") || !MIME[extname(file)]) return send(res, 404, { error: "NOT_FOUND" });
    try {
      const data = await readFile(file);
      res.writeHead(200, { "content-type": MIME[extname(file)]!, "cache-control": "no-store", "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", "x-content-type-options": "nosniff" });
      res.end(data);
    } catch { send(res, 404, { error: "NOT_FOUND" }); }
  };
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://x");
      if (req.method === "GET" && (url.pathname === "/app" || url.pathname.startsWith("/app/"))) return await serveStatic(url.pathname, res);
      if (opts.identityEnabled === false && url.pathname.startsWith("/v1/patients/identity/")) return send(res, 503, { error: "IDENTITY_NOT_CONFIGURED", message: "patient identity is switched off until RM_IDENTITY_KEY is configured" });
      const route = routes.find((r) => r.method === req.method && r.re.test(url.pathname));
      if (!route) return send(res, 404, { error: "NOT_FOUND" });
      const chunks: Buffer[] = []; let size = 0;
      for await (const ch of req) { size += (ch as Buffer).length; if (size > 600 * 1024 * 1024) return send(res, 413, { error: "TOO_LARGE" }); chunks.push(ch as Buffer); }
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
      const p = route.auth ? tokens.verify(req.headers.authorization?.replace(/^Bearer /, "")) : (undefined as unknown as Principal);
      const out = await route.h({ p, body, params: route.re.exec(url.pathname)!.slice(1), query: url.searchParams, headers: req.headers });
      if (out instanceof RawResponse) { res.writeHead(out.status, { "cache-control": "no-store", ...out.headers }); return void res.end(out.body); }
      send(res, 200, out);
    } catch (e) {
      const code = e instanceof DomainError && e.code === "RATE_LIMITED" ? 429 : status(e);
      // never leak internals; domain codes are safe, everything else is opaque
      send(res, code, e instanceof DomainError ? { error: e.code, message: e.message, ...((e as any).blockers ? { blockers: (e as any).blockers } : {}) } : { error: "INTERNAL" });
      if (code === 500) console.error(e);
    }
  });
}
