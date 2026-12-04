import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { Metrics } from "./metrics.ts";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { DomainError } from "@kiorly/vertical-framework";
import type { App } from "./app.ts";
import type { Principal, TokenService } from "./auth.ts";
import { GateError } from "./core.ts";
import { requestStats } from "@kiorex/engines";

const STATUS: Record<string, number> = { PAY_NOT_CONFIGURED: 503, METHOD_NOT_ALLOWED: 400, PAY_UNAVAILABLE: 503, ONLINE_PAY_NOT_CONFIGURED: 409, NOTHING_DUE: 409, USE_KIORLY_PAY: 409, PAY_MERCHANT_SCOPE: 403, PAY_NO_ELIGIBLE_PROVIDER: 422, PAY_REFUND_EXCEEDS_CAPTURE: 409, NOT_READY: 503, AUDIT_CHAIN_BROKEN: 409, STATION_BUSY: 409, PROVIDER_ERROR: 502, PROVIDER_NOT_CONFIGURED: 503, UPLOAD_QUARANTINED: 422, UPLOAD_NOT_VERIFIED_CLEAN: 422, CONFLICT_RETRY: 409,
  BAD_REQUEST: 400, DEV_ROLE_UNKNOWN: 400, NOT_STAFF: 403, ORG_CHOICE_REQUIRED: 409, PASSPORT_NOT_CONFIGURED: 503, PASSPORT_UNAVAILABLE: 503, CHECKOUT_HOST_NOT_ALLOWED: 502, IDEMPOTENCY_KEY_REQUIRED: 400, UNAUTHENTICATED: 401, FORBIDDEN: 403, FEATURE_DISABLED: 403, CREDENTIAL_REQUIRED: 403, NOT_FOUND: 404,
  VERSION_CONFLICT: 409, SLOT_UNAVAILABLE: 409, DUPLICATE: 409, INVALID_TRANSITION: 409, TERMINAL_STATE: 409, SIGNED_IMMUTABLE: 409, BASE_NOT_SIGNED: 409, CANNOT_START: 409,
  DISINFECTION_REQUIRED: 409, PACK_NOT_RELEASED: 409, PACK_EXPIRED: 409, PACK_ALREADY_USED: 409, PACK_RECALLED: 409, CYCLE_MISMATCH: 409, NO_POLICY_CONFIGURED: 409, BI_ALREADY_RECORDED: 409,
  MARKETPLACE_CLOSED: 409, CONSENT_REQUIRED: 409, TEMPLATE_NOT_APPROVED: 409, LEGAL_REVIEW_REQUIRED: 409, ALLERGY_CHECK_REQUIRED: 409, CONTROLLED_NOT_PERMITTED: 422, INVALID_SIGNATURE: 401, COMMS_NOT_CONFIGURED: 503, OVERPAYMENT: 409, REFUND_TOO_LARGE: 409, HAS_RECEIPTS: 409, PRICE_MISSING: 409, COVERAGE_REQUIRED: 409, COVERAGE_EXPIRED: 409, NOT_LINKED: 403, LINK_CODE_INVALID: 400, ATTACHMENT_TOO_LARGE: 413, INTEGRATION_NOT_CONFIGURED: 501, GUARDIAN_REQUIRED: 409, CHAIR_UNAVAILABLE: 409, IDEMPOTENCY_KEY_REUSED: 409, NOT_A_BI_FAILURE: 409, ITEM_DONE: 409,
};
const status = (e: unknown) => (e instanceof DomainError ? STATUS[e.code] ?? 422 : 500);

interface Req { p: Principal; body: Rec; params: string[]; query: URLSearchParams; key: string }
/** A handler may answer with raw bytes (file download, CSV) instead of JSON. */
export interface RawReply { __raw: true; status?: number; headers: Record<string, string>; body: Buffer | string }
type Rec = Record<string, any>;
interface Route { method: string; path: string; re: RegExp; auth: boolean; needsKey: boolean; big: boolean; h: (r: Req) => Promise<unknown> }

export interface ServerOptions { devLogin?: boolean; staff?: import("./staff-signin.ts").StaffSignIn; webRoot?: string; corsOrigins?: string[]; metricsToken?: string; log?: (line: string) => void; metrics?: Metrics; ready?: () => Promise<boolean>; scrapeGauges?: () => Promise<Record<string, number>> }
/** The linked patient a service-plane call speaks for (nothing else from the body reaches the read operations). */
const svcWho = (b: Rec | undefined) => ({ patientRef: b?.patientRef, kiorexUserRef: b?.kiorexUserRef });
export function buildServer(app: App, tokens: TokenService, opts: ServerOptions = {}): Server & { routeTable: { method: string; path: string; auth: boolean }[] } {
  const metrics = opts.metrics ?? new Metrics();
  const routes: Route[] = [];
  const add = (method: string, path: string, h: Route["h"], o: { auth?: boolean; read?: boolean; big?: boolean } = {}) =>
    routes.push({ method, path, re: new RegExp(`^${path.replace(/:[a-zA-Z]+/g, "([^/]+)")}$`), auth: o.auth ?? true, needsKey: method !== "GET" && !o.read, big: !!o.big, h });
  const w = (path: string, h: Route["h"], method = "POST") => add(method, path, h);
  const r = (path: string, h: Route["h"], method = "GET") => add(method, path, h, { read: true });

  r("/v1/mobile/bootstrap", ({ p }) => app.mobileBootstrap(p));
  r("/v1/mobile/work-orders", ({ p }) => app.mobileWorkOrders(p));
  // Staff sign-in through Kiorex Passport (staff-signin.ts): the sign-in page reads what is available; the code exchange answers a product session; admins manage staff links
  add("GET", "/v1/auth/config", async () => (opts.staff ? opts.staff.config(!!opts.devLogin) : { passport: { enabled: false, reason: "NOT_CONFIGURED" }, devLogin: !!opts.devLogin }), { auth: false, read: true });
  if (opts.staff) {
    const st = opts.staff;
    add("POST", "/v1/auth/passport", ({ body }) => st.signIn(body ?? {}), { auth: false, read: true });
    r("/v1/staff", ({ p }) => st.list(p));
    w("/v1/staff", ({ p, body }) => st.invite(p, body ?? {}));
    w("/v1/staff/:id/revoke", ({ p, params }) => st.revoke(p, params[0]!));
  }
  if (opts.devLogin) { // development and simulated mode only (main.ts); production signs in through Kiorex Passport OIDC
    add("GET", "/v1/auth/dev-orgs", async () => ({ orgs: await app.mobileDevOrgs() }), { auth: false, read: true });
    add("POST", "/v1/auth/dev-login", ({ body }) => app.mobileDevLogin(String(body?.orgSlug ?? ""), String(body?.role ?? "")), { auth: false, read: true });
  }
  // admin plane
  w("/v1/admin/organizations", ({ p, body }) => app.provisionOrganization(p, body));
  w("/v1/admin/organizations/:id/flags", ({ p, params, body, key }) => app.setFlags(p, { ...body, orgId: params[0] }, key), "PUT");
  w("/v1/admin/organizations/:id/entitlements", ({ p, params, body, key }) => app.setEntitlements(p, { ...body, orgId: params[0] }, key), "PUT");
  w("/v1/marketplace/switch", ({ p, body, key }) => app.setMarketplaceSwitch(p, body, key), "PUT");
  w("/v1/config/dental/:layer", ({ p, params, body, key }) => app.setConfig(p, { ...body, layer: params[0] }, key), "PUT");
  w("/v1/config/dental/:layer/rollback", ({ p, params, body, key }) => app.rollbackConfig(p, { ...body, layer: params[0] }, key));
  r("/v1/config/dental/:layer/history", ({ p, params }) => app.configHistory(p, { layer: params[0] }));
  r("/v1/config/effective", ({ p }) => app.effectiveConfig(p, {}));
  w("/v1/config/price-list", ({ p, body, key }) => app.setPriceList(p, body, key), "PUT");
  r("/v1/config/price-list", ({ p }) => app.getPriceList(p, {}));
  r("/v1/mode", ({ p }) => app.mode(p, {}));
  r("/v1/ops/slo", async ({ p }) => { if (p.role !== "KIORLY_ADMIN") throw new DomainError("FORBIDDEN", "platform operations only: the figures cover every tenant served by this process"); return { ...requestStats.availabilityReport(metrics.stats, { name: "api-availability", target: 0.999 }), latency: metrics.stats.summary(() => true, 60) }; });
  w("/v1/queue/tickets", ({ p, body, key }) => app.queueJoin(p, body, key));
  w("/v1/queue/call-next", ({ p, body, key }) => app.queueCallNext(p, body, key));
  r("/v1/queue/board", ({ p }) => app.queueBoard(p, {}));
  r("/v1/queue/tickets/:id", ({ p, params }) => app.queueTicket(p, { ticketId: params[0]! }));
  w("/v1/queue/tickets/:id/:event", ({ p, params, body, key }) => app.queueEvent(p, { ...body, ticketId: params[0], event: params[1] }, key));
  r("/v1/providers", ({ p }) => app.providerSettingsList(p, {}));
  w("/v1/providers/:family", ({ p, params, body, key }) => app.providerSettings(p, { ...body, family: params[0] }, key), "PUT");
  w("/v1/patients/:ref/coverage/:payer/eligibility", ({ p, params, key }) => app.providerEligibility(p, { patientRef: params[0], payerId: params[1] }, key));
  w("/v1/claims/:id/provider-submit", ({ p, params, key }) => app.providerClaimSubmit(p, { claimId: params[0] }, key));
  r("/v1/audit", ({ p }) => app.auditTrail(p, {}));
  add("POST", "/api/v1/webhooks/kiorex/communications", async () => ({}), { auth: false, read: true }); // handled before the body parser (raw bytes)
  add("POST", "/v1/pay/callbacks", async () => ({}), { auth: false, read: true }); // WS5 Kiorly Pay product callback: signed over the raw bytes, handled before the body parser
  // WS5 Kiorly Pay (flag dental.kiorly_pay): online payment of an issued invoice (full, partial or an instalment), list, refund; merchants set by a Kiorly administrator
  w("/v1/invoices/:id/online-payments", ({ p, params, body, key }) => app.kpStart(p, { ...body, invoiceId: params[0] }, key));
  r("/v1/invoices/:id/online-payments", ({ p, params }) => app.kpList(p, { invoiceId: params[0] }));
  w("/v1/invoices/:id/online-payments/:intentId/refunds", ({ p, params, body, key }) => app.kpRefund(p, { ...body, invoiceId: params[0], intentId: params[1] }, key));
  // WS5 patient side (Kiorex patient app, patient token scoped by patientRef, flag dental.kiorly_pay): own open invoices and instalments, start a payment
  // (the Kiorly Pay CheckoutAction), payment and refund status. Payment and refund status stay readable with the flag off (payments already made stay serviceable).
  r("/v1/me/invoices", ({ p }) => app.kpPatientInvoices(p, {}));
  w("/v1/me/invoices/:id/payments", ({ p, params, body, key }) => app.kpPatientStart(p, { ...body, invoiceId: params[0] }, key));
  r("/v1/me/payments", ({ p }) => app.kpPatientPayments(p, {}));
  r("/v1/me/payments/:intentId", ({ p, params }) => app.kpPatientPayment(p, { intentId: params[0] }));
  r("/v1/me/refunds", ({ p }) => app.kpPatientRefunds(p, {}));
  // the same operations for the Kiorex platform's dental-care proxy (service credential with dental.patient_service, linked patient named in the body, dental.patient_app on)
  add("POST", "/v1/service/pay/invoices", ({ p, body }) => app.kpPatientInvoices(p, svcWho(body)), { read: true });
  w("/v1/service/pay/invoices/:id/payments", ({ p, params, body, key }) => app.kpPatientStart(p, { ...body, invoiceId: params[0] }, key));
  add("POST", "/v1/service/pay/payments", ({ p, body }) => app.kpPatientPayments(p, svcWho(body)), { read: true });
  add("POST", "/v1/service/pay/payments/:intentId", ({ p, params, body }) => app.kpPatientPayment(p, { ...svcWho(body), intentId: params[0] }), { read: true });
  add("POST", "/v1/service/pay/refunds", ({ p, body }) => app.kpPatientRefunds(p, svcWho(body)), { read: true });
  w("/v1/platform/orgs/:id/kiorly-pay", ({ p, params, body, key }) => app.kpSetMerchants(p, { ...body, orgId: params[0] }, key), "PUT");
  r("/v1/inbound/events", ({ p, body }) => app.deliverInbound(p, body ?? {}), "POST"); // idempotent on the event id, so no Idempotency-Key
  r("/v1/inbound/events", ({ p, query }) => app.listInbound(p, query.get("state") ?? undefined));
  w("/v1/inbound/events/replay", ({ p, body }) => app.replayInbound(p, body ?? {}));
  r("/v1/outbound/events", ({ p, query }) => app.listOutbound(p, query.get("status") ?? undefined));
  w("/v1/outbound/events/replay", ({ p, body }) => app.replayOutbound(p, body ?? {}));
  r("/v1/audit/chain", ({ p }) => app.auditChainVerify(p, {}));
  w("/v1/audit/chain/seal", ({ p, key }) => app.auditChainSeal(p, {}, key));
  // patients and charts
  w("/v1/patients", ({ p, body, key }) => app.registerPatient(p, body, key));
  r("/v1/patients/:ref", ({ p, params }) => app.getPatient(p, { patientRef: params[0]! }));
  r("/v1/patients/:ref/exams", ({ p, params }) => app.listExams(p, { patientRef: params[0]! }));
  r("/v1/patients/:ref/plans", ({ p, params }) => app.plans.list(p, { patientRef: params[0]! }));
  r("/v1/patients/:ref/imaging-availability", ({ p, params, query }) => app.imgAvailability(p, { patientRef: params[0]!, ...(query.get("tooth") ? { tooth: Number(query.get("tooth")) } : {}) }));
  w("/v1/exams", ({ p, body, key }) => app.startExam(p, body, key));
  w("/v1/exams/:id/teeth/:fdi", ({ p, params, body, key }) => app.chart(p, { ...body, examId: params[0], tooth: params[1] }, key), "PUT");
  w("/v1/exams/:id/sign", ({ p, params, body, key }) => app.sign(p, { ...body, examId: params[0] }, key));
  w("/v1/exams/:id/amend", ({ p, params, body, key }) => app.amend(p, { ...body, examId: params[0] }, key));
  r("/v1/exams/:id", ({ p, params }) => app.getExam(p, { examId: params[0]! }));
  r("/v1/exams/:id/compare/:other", ({ p, params }) => app.compareExams(p, { examId: params[0], otherId: params[1] }));
  w("/v1/perio", ({ p, body, key }) => app.startPerio(p, body, key));
  w("/v1/perio/:id/teeth/:fdi", ({ p, params, body, key }) => app.recordPerio(p, { ...body, perioId: params[0], tooth: params[1] }, key), "PUT");
  w("/v1/perio/:id/sign", ({ p, params, body, key }) => app.signPerio(p, { ...body, perioId: params[0] }, key));
  r("/v1/perio/:id", ({ p, params }) => app.getPerio(p, { perioId: params[0]! }));
  r("/v1/perio/:id/summary", ({ p, params }) => app.perioSummary(p, { perioId: params[0]! }));
  r("/v1/perio/:id/compare/:other", ({ p, params }) => app.perioCompare(p, { perioId: params[0], otherId: params[1] }));
  // treatment plans
  w("/v1/plans", ({ p, body, key }) => app.plans.draft(p, body, key));
  for (const [path, fn] of [["present", app.plans.present], ["accept", app.plans.accept], ["decline", app.plans.decline], ["cancel", app.plans.cancel]] as const)
    w(`/v1/plans/:id/${path}`, ({ p, params, body, key }) => fn(p, { ...body, planId: params[0] }, key));
  w("/v1/plans/:id/items/:item/consent", ({ p, params, body, key }) => app.plans.itemConsent(p, { ...body, planId: params[0], itemId: params[1] }, key));
  w("/v1/plans/:id/items/:item/session", ({ p, params, body, key }) => app.plans.session(p, { ...body, planId: params[0], itemId: params[1] }, key));
  w("/v1/plans/:id/items/:item/status", ({ p, params, body, key }) => app.plans.itemState(p, { ...body, planId: params[0], itemId: params[1] }, key));
  w("/v1/plans/:id/items/:item/payment", ({ p, params, body, key }) => app.plans.payment(p, { ...body, planId: params[0], itemId: params[1] }, key));
  w("/v1/plans/:id/items/:item/insurance", ({ p, params, body, key }) => app.plans.insurance(p, { ...body, planId: params[0], itemId: params[1] }, key));
  r("/v1/plans/:id", ({ p, params }) => app.plans.get(p, { planId: params[0]! }));
  r("/v1/plans/:id/status", ({ p, params }) => app.plans.status(p, { planId: params[0]! }));
  r("/v1/plans/:id/estimate", ({ p, params, body }) => app.plans.estimate(p, { ...body, planId: params[0] }), "POST");
  // dental laboratory work orders
  w("/v1/work-orders", ({ p, body, key }) => app.woDraft(p, body, key));
  r("/v1/work-orders", ({ p }) => app.woList(p, {}));
  w("/v1/work-orders/:id/disinfect", ({ p, params, body, key }) => app.woDisinfect(p, { ...body, workOrderId: params[0] }, key));
  w("/v1/work-orders/:id/events/:event", ({ p, params, body, key }) => app.woEvent(p, { ...body, workOrderId: params[0], event: params[1] }, key));
  r("/v1/work-orders/:id", ({ p, params }) => app.woGet(p, { workOrderId: params[0]! }));
  r("/v1/work-orders/:id/overview", ({ p, params }) => app.woOverview(p, { workOrderId: params[0]! }));
  // sterilization
  w("/v1/sterilizer-cycles", ({ p, body, key }) => app.cycleRecord(p, body, key));
  w("/v1/sterilizer-cycles/:id/bi-result", ({ p, params, body, key }) => app.biResult(p, { ...body, cycleId: params[0] }, key));
  r("/v1/sterilizer-cycles/:id", ({ p, params }) => app.cycleGet(p, { cycleId: params[0]! }));
  r("/v1/sterilizer-cycles/:id/recall", ({ p, params }) => app.recallGet(p, { cycleId: params[0]! }));
  w("/v1/packs", ({ p, body, key }) => app.packCreate(p, body, key));
  w("/v1/packs/:id/use", ({ p, params, body, key }) => app.packUse(p, { ...body, packId: params[0] }, key));
  r("/v1/packs/:id", ({ p, params }) => app.packGet(p, { packId: params[0]! }));
  // chairs and equipment
  w("/v1/chairs", ({ p, body, key }) => app.chairCreate(p, body, key));
  w("/v1/chair-bookings", ({ p, body, key }) => app.chairBook(p, body, key));
  w("/v1/chair-bookings/:ref/cancel", ({ p, params, key }) => app.chairBookingCancel(p, { appointmentRef: params[0] }, key));
  r("/v1/chairs/:id/bookings", ({ p, params }) => app.chairBookings(p, { chairId: params[0]! }));
  w("/v1/equipment", ({ p, body, key }) => app.eqCreate(p, body, key));
  w("/v1/equipment/:id/status", ({ p, params, body, key }) => app.eqStatus(p, { ...body, equipmentId: params[0] }, key));
  r("/v1/equipment", ({ p }) => app.eqList(p, {}));
  // imaging and marketplace
  w("/v1/imaging-requests", ({ p, body, key }) => app.imgRequest(p, body, key));
  w("/v1/imaging-requests/:id/retry", ({ p, params, key }) => app.imgRetry(p, { requestId: params[0] }, key));
  r("/v1/imaging-requests/:id", ({ p, params }) => app.imgGet(p, { requestId: params[0]! }));
  w("/v1/imaging-studies", ({ p, body, key }) => app.studyLink(p, body, key));
  w("/v1/marketplace/listing-plan", ({ p, body, key }) => app.listingPlan(p, body, key));
  // front desk: patients, appointments, recalls, reminders
  r("/v1/patients", ({ p, query }) => app.searchPatients(p, { q: query.get("q") ?? "", limit: Number(query.get("limit") ?? 30) }));
  w("/v1/patients/:ref/profile", ({ p, params, body, key }) => app.updateProfile(p, { ...body, patientRef: params[0] }, key), "PUT");
  r("/v1/patients/:ref/summary", ({ p, params }) => app.summary(p, { patientRef: params[0]! }));
  w("/v1/patients/:ref/link-code", ({ p, params, key }) => app.linkCode(p, { patientRef: params[0] }, key));
  r("/v1/chairs", ({ p }) => app.chairList(p, {}));
  w("/v1/chairs/:id/status", ({ p, params, body, key }) => app.chairStatus(p, { ...body, chairId: params[0] }, key));
  r("/v1/chairs/:id/free-slots", ({ p, params, query }) => app.freeSlotsOp(p, { chairId: params[0]!, date: query.get("date") ?? "", minutes: Number(query.get("minutes") ?? 30) }));
  w("/v1/appointments", ({ p, body, key }) => app.apptBook(p, body, key));
  r("/v1/appointments", ({ p, query }) => app.apptList(p, { ...(query.get("from") ? { from: query.get("from")! } : {}), ...(query.get("to") ? { to: query.get("to")! } : {}), ...(query.get("chairId") ? { chairId: query.get("chairId")! } : {}), ...(query.get("dentistId") ? { dentistId: query.get("dentistId")! } : {}), ...(query.get("patientRef") ? { patientRef: query.get("patientRef")! } : {}) }));
  r("/v1/appointments/:id", ({ p, params }) => app.apptGet(p, { appointmentId: params[0]! }));
  w("/v1/appointments/:id/events/:event", ({ p, params, body, key }) => app.apptEvent(p, { ...body, appointmentId: params[0], event: params[1] }, key));
  w("/v1/appointments/:id/reschedule", ({ p, params, body, key }) => app.apptReschedule(p, { ...body, appointmentId: params[0] }, key));
  w("/v1/recalls", ({ p, body, key }) => app.recallOpen(p, body, key));
  r("/v1/recalls", ({ p, query }) => app.recallList(p, { ...(query.get("status") ? { status: query.get("status")! } : {}), ...(query.get("patientRef") ? { patientRef: query.get("patientRef")! } : {}), ...(query.get("dueBefore") ? { dueBefore: query.get("dueBefore")! } : {}) }));
  w("/v1/recalls/:id/events/:event", ({ p, params, body, key }) => app.recallDo(p, { ...body, recallId: params[0], event: params[1] }, key));
  w("/v1/recalls/:id/remind", ({ p, params, body, key }) => app.recallRemind(p, { ...body, recallId: params[0] }, key));
  r("/v1/reminders", ({ p }) => app.reminderList(p, {}));
  add("POST", "/v1/reminders/run", async ({ p }) => { if (!p.permissions.includes("dental.admin") && p.role !== "KIORLY_ADMIN") throw new DomainError("FORBIDDEN", "missing dental.admin"); return app.runReminders(p.orgId); }, { read: true });
  // clinical records
  w("/v1/notes", ({ p, body, key }) => app.noteDraft(p, body, key));
  w("/v1/notes/:id", ({ p, params, body, key }) => app.noteEdit(p, { ...body, noteId: params[0] }, key), "PUT");
  w("/v1/notes/:id/sign", ({ p, params, body, key }) => app.noteSign(p, { ...body, noteId: params[0] }, key));
  r("/v1/patients/:ref/notes", ({ p, params }) => app.noteList(p, { patientRef: params[0]! }));
  w("/v1/consent-templates", ({ p, body, key }) => app.tplCreate(p, body, key));
  w("/v1/consent-templates/seed", ({ p, key }) => app.tplSeed(p, {}, key));
  r("/v1/consent-templates", ({ p }) => app.tplList(p, {}));
  w("/v1/consent-templates/:id", ({ p, params, body, key }) => app.tplEdit(p, { ...body, templateId: params[0] }, key), "PUT");
  w("/v1/consent-templates/:id/approve", ({ p, params, body, key }) => app.tplApprove(p, { ...body, templateId: params[0] }, key));
  w("/v1/consents", ({ p, body, key }) => app.csSign(p, body, key));
  w("/v1/consents/:id/withdraw", ({ p, params, body, key }) => app.csWithdraw(p, { ...body, consentId: params[0] }, key));
  r("/v1/patients/:ref/consents", ({ p, params }) => app.csList(p, { patientRef: params[0]! }));
  w("/v1/prescriptions", ({ p, body, key }) => app.rxDraft(p, body, key));
  w("/v1/prescriptions/:id/issue", ({ p, params, body, key }) => app.rxIssue(p, { ...body, prescriptionId: params[0] }, key));
  w("/v1/prescriptions/:id/cancel", ({ p, params, body, key }) => app.rxCancel(p, { ...body, prescriptionId: params[0] }, key));
  w("/v1/prescriptions/:id/handoff", ({ p, params, body, key }) => app.rxHandoff(p, { ...body, prescriptionId: params[0] }, key));
  r("/v1/patients/:ref/prescriptions", ({ p, params }) => app.rxList(p, { patientRef: params[0]! }));
  add("POST", "/v1/attachments", ({ p, body, key }) => app.atUpload(p, body, key), { big: true });
  r("/v1/patients/:ref/attachments", ({ p, params, query }) => app.atList(p, { patientRef: params[0]!, ...(query.get("tooth") ? { tooth: Number(query.get("tooth")) } : {}) }));
  r("/v1/attachments/:id/content", async ({ p, params }): Promise<RawReply> => { const a = await app.atGet(p, { attachmentId: params[0]! }); return { __raw: true, headers: { "content-type": a.mime, "content-disposition": `attachment; filename="${a.filename.replace(/"/g, "")}"`, "x-content-type-options": "nosniff", "cache-control": "private, no-store" }, body: a.data }; });
  w("/v1/attachments/:id/archive", ({ p, params, body, key }) => app.atArchive(p, { ...body, attachmentId: params[0] }, key));
  w("/v1/specialty/endo", ({ p, body, key }) => app.endo(p, body, key));
  w("/v1/specialty/implants", ({ p, body, key }) => app.implantPlan(p, body, key));
  w("/v1/specialty/implants/:id/place", ({ p, params, body, key }) => app.implantPlace(p, { ...body, recordId: params[0] }, key));
  w("/v1/specialty/implants/:id/events/:event", ({ p, params, body, key }) => app.implantDo(p, { ...body, recordId: params[0], event: params[1] }, key));
  w("/v1/specialty/ortho", ({ p, body, key }) => app.orthoOpen(p, body, key));
  w("/v1/specialty/ortho/:id/events/:event", ({ p, params, body, key }) => app.orthoDo(p, { ...body, recordId: params[0], event: params[1] }, key));
  w("/v1/specialty/pediatric", ({ p, body, key }) => app.pedi(p, body, key));
  w("/v1/specialty/surgery", ({ p, body, key }) => app.surgery(p, body, key));
  r("/v1/patients/:ref/specialty", ({ p, params, query }) => app.spList(p, { patientRef: params[0]!, ...(query.get("kind") ? { kind: query.get("kind")! } : {}) }));
  // money
  w("/v1/config/fee-schedule", ({ p, body, key }) => app.feeSet(p, body, key), "PUT");
  r("/v1/sterilizer-cycles", ({ p }) => app.cycleList(p, {}));
  r("/v1/packs", ({ p }) => app.packList(p, {}));
  r("/v1/admin/health", ({ p }) => app.health(p, {}));
  r("/v1/catalog/localization", ({ p }) => app.localization(p, {}));
  r("/v1/catalog/procedures", ({ p }) => app.catalogue(p, {}));
  w("/v1/invoices", ({ p, body, key }) => app.invDraft(p, body, key));
  r("/v1/invoices", ({ p, query }) => app.invList(p, { ...(query.get("patientRef") ? { patientRef: query.get("patientRef")! } : {}), ...(query.get("status") ? { status: query.get("status")! } : {}) }));
  r("/v1/invoices/:id", ({ p, params }) => app.invGet(p, { invoiceId: params[0]! }));
  w("/v1/invoices/:id/issue", ({ p, params, body, key }) => app.invIssue(p, { ...body, invoiceId: params[0] }, key));
  w("/v1/invoices/:id/payments", ({ p, params, body, key }) => app.invPay(p, { ...body, invoiceId: params[0] }, key));
  w("/v1/invoices/:id/refunds", ({ p, params, body, key }) => app.invRefund(p, { ...body, invoiceId: params[0] }, key));
  w("/v1/invoices/:id/void", ({ p, params, body, key }) => app.invVoid(p, { ...body, invoiceId: params[0] }, key));
  w("/v1/payers/:id", ({ p, params, body, key }) => app.payerSet(p, { ...body, payerId: params[0] }, key), "PUT");
  r("/v1/payers", ({ p }) => app.payerList(p, {}));
  w("/v1/patients/:ref/coverage", ({ p, params, body, key }) => app.coverageSet(p, { ...body, patientRef: params[0] }, key), "PUT");
  r("/v1/patients/:ref/coverage", ({ p, params }) => app.coverageList(p, { patientRef: params[0]! }));
  w("/v1/claims", ({ p, body, key }) => app.clDraft(p, body, key));
  r("/v1/claims", ({ p, query }) => app.clList(p, { ...(query.get("patientRef") ? { patientRef: query.get("patientRef")! } : {}), ...(query.get("state") ? { state: query.get("state")! } : {}) }));
  w("/v1/claims/:id/events/:event", ({ p, params, body, key }) => app.clDo(p, { ...body, claimId: params[0], event: params[1] }, key));
  r("/v1/dashboard", ({ p }) => app.dashboard(p, {}));
  r("/v1/reports", ({ p, query }) => app.reports(p, { ...(query.get("from") ? { from: query.get("from")! } : {}), ...(query.get("to") ? { to: query.get("to")! } : {}) }));
  r("/v1/reports/invoices.csv", async ({ p, query }): Promise<RawReply> => { const o = await app.csv(p, { ...(query.get("from") ? { from: query.get("from")! } : {}), ...(query.get("to") ? { to: query.get("to")! } : {}) }); return { __raw: true, headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${o.filename}"`, "cache-control": "private, no-store" }, body: o.csv }; });
  // onboarding (platform admin) and the patient-app service plane
  r("/v1/admin/organizations/:id/onboarding", ({ p, params }) => app.onboardingStatus(p, { orgId: params[0]! }));
  w("/v1/admin/onboard", ({ p, body, key }) => app.onboard(p, body, key));
  r("/v1/admin/organizations", ({ p }) => app.listOrganizations(p));
  r("/v1/onboarding", ({ p }) => app.onboardingStatus(p, { orgId: p.orgId }));
  w("/v1/service/link/redeem", ({ p, body, key }) => app.redeem(p, body, key));
  w("/v1/service/link/revoke", ({ p, body, key }) => app.revokeLink(p, body, key));
  add("POST", "/v1/service/patient-home", ({ p, body }) => app.patientHome(p, body), { read: true });
  w("/v1/service/appointment-request", ({ p, body, key }) => app.patientRequest(p, body, key));
  add("GET", "/healthz", async () => ({ ok: true }), { auth: false });
  add("GET", "/readyz", async () => { if (!(await (opts.ready?.() ?? Promise.resolve(true)))) throw new DomainError("NOT_READY", "database unavailable or migrations pending"); return { ready: true }; }, { auth: false });

  const send = (res: ServerResponse, code: number, payload: unknown, extra: Record<string, string> = {}) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra }); res.end(JSON.stringify(payload)); };
  const readBody = async (req: IncomingMessage, limit: number): Promise<Rec> => {
    const chunks: Buffer[] = []; let size = 0;
    for await (const ch of req) { size += (ch as Buffer).length; if (size > limit) throw new DomainError("BAD_REQUEST", "body too large"); chunks.push(ch as Buffer); }
    if (!chunks.length) return {};
    try { const b = JSON.parse(Buffer.concat(chunks).toString()); if (b && typeof b === "object" && !Array.isArray(b)) return b; } catch { /* fall through */ }
    throw new DomainError("BAD_REQUEST", "body must be a JSON object");
  };
  const WEB = resolve(opts.webRoot ?? join(import.meta.dirname, "../../dental-web/public"));
  const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json", ".ico": "image/x-icon", ".woff2": "font/woff2" };
  const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
  /** Static workspace: GET /app/* only, traversal-safe, strict CSP (no inline script, no third-party origins). */
  const serveStatic = async (pathname: string, res: ServerResponse) => {
    const rel = pathname === "/app" || pathname === "/app/" ? "index.html" : pathname.slice("/app/".length);
    const file = resolve(WEB, normalize(rel));
    if (!file.startsWith(WEB + "/") || !MIME[extname(file)]) return send(res, 404, { error: "NOT_FOUND", code: "NOT_FOUND" });
    let data: Buffer; try { data = await readFile(file); } catch { return send(res, 404, { error: "NOT_FOUND", code: "NOT_FOUND" }); }
    res.writeHead(200, { "content-type": MIME[extname(file)]!, "cache-control": "no-store", "content-security-policy": CSP, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "permissions-policy": "camera=(), microphone=(), geolocation=()" }); res.end(data);
  };
  const loopback = (a?: string) => a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
  const server = createServer(async (req, res) => {
    const t0 = Date.now(); let pattern = "unmatched"; let who = "-"; let code = 200;
    try {
      const url = new URL(req.url ?? "/", "http://x");
      const origin = req.headers.origin;
      if (origin && opts.corsOrigins?.includes(origin)) { res.setHeader("access-control-allow-origin", origin); res.setHeader("vary", "origin"); res.setHeader("access-control-allow-headers", "authorization, content-type, idempotency-key"); res.setHeader("access-control-allow-methods", "GET, POST, PUT, OPTIONS"); }
      if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
      if (req.method === "GET" && url.pathname === "/") { res.writeHead(302, { location: "/app/" }); return res.end(); }
      if (req.method === "GET" && (url.pathname === "/app" || url.pathname.startsWith("/app/"))) return await serveStatic(url.pathname, res);
      if (req.method === "GET" && url.pathname === "/metrics") {
        const tok = req.headers.authorization?.replace(/^Bearer /, "");
        if (opts.metricsToken ? tok !== opts.metricsToken : !loopback(req.socket.remoteAddress)) return send(res, 403, { error: "FORBIDDEN", code: "FORBIDDEN" });
        res.writeHead(200, { "content-type": "text/plain; version=0.0.4", "cache-control": "no-store" }); return res.end(metrics.render(await (opts.scrapeGauges?.() ?? Promise.resolve({}))));
      }
      const route = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
      if (!route) { code = 404; return send(res, 404, { error: "NOT_FOUND", code: "NOT_FOUND" }); }
      pattern = route.path;
      // 1. authentication, before anything else (including the body)
      const p = route.auth ? tokens.verify(req.headers.authorization?.replace(/^Bearer /, "")) : (undefined as unknown as Principal);
      who = p ? `${p.orgId}` : "-";
      if (p?.role === "PATIENT" && !route.path.startsWith("/v1/me/")) throw new DomainError("FORBIDDEN", "a patient token reaches only the patient's own /v1/me/ routes");
      if (route.path === "/v1/pay/callbacks") { // WS5: the signature covers the raw bytes
        const chunks: Buffer[] = []; let size = 0; for await (const ch of req) { size += (ch as Buffer).length; if (size > 1_000_000) throw new DomainError("BAD_REQUEST", "body too large"); chunks.push(ch as Buffer); }
        return send(res, 200, await app.kpCallback(Buffer.concat(chunks).toString(), req.headers));
      }
      if (route.path === "/api/v1/webhooks/kiorex/communications") { // ADR-101 hub callback: the signature covers the raw bytes, so they are read as they are
        const chunks: Buffer[] = []; let size = 0; for await (const ch of req) { size += (ch as Buffer).length; if (size > 1_000_000) throw new DomainError("BAD_REQUEST", "body too large"); chunks.push(ch as Buffer); }
        return send(res, 200, await app.receiveCommsStatus(Buffer.concat(chunks).toString(), req.headers));
      }
      const body = await readBody(req, route.big ? 9_500_000 : 1_000_000);
      const key = String(req.headers["idempotency-key"] ?? "");
      if (route.needsKey && route.auth && !/^[A-Za-z0-9_.:~-]{8,120}$/.test(key)) throw new DomainError("IDEMPOTENCY_KEY_REQUIRED", "send an Idempotency-Key header (8 to 120 characters)");
      const out = await route.h({ p, body, params: route.re.exec(url.pathname)!.slice(1).map(decodeURIComponent), query: url.searchParams, key });
      if (out && typeof out === "object" && (out as RawReply).__raw) { const o = out as RawReply; res.writeHead(o.status ?? 200, o.headers); return res.end(o.body); }
      send(res, 200, out);
    } catch (e) {
      code = status(e);
      send(res, code, e instanceof DomainError ? { error: e.code, code: e.code, message: e.message, ...(e instanceof GateError ? e.details : {}) } : { error: "INTERNAL", code: "INTERNAL" });
      if (code === 500) console.error(e);
    } finally {
      metrics.observe(req.method ?? "-", pattern, code, Date.now() - t0);
      // One structured line per request: route pattern, status, duration, tenant. Never a body, a query string, a name or an id from the path.
      opts.log?.(JSON.stringify({ t: new Date().toISOString(), m: req.method, route: pattern, status: code, ms: Date.now() - t0, org: who }));
    }
  });
  /** The registered routes, for contract tests (the tenant isolation sweep walks every one). */
  return Object.assign(server, { routeTable: routes.map((r) => ({ method: r.method, path: r.path, auth: r.auth })) });
}
