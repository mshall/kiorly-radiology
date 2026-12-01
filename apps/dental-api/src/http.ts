import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { DomainError } from "@kiorly/vertical-framework";
import type { App } from "./app.ts";
import type { Principal, TokenService } from "./auth.ts";
import { GateError } from "./core.ts";

const STATUS: Record<string, number> = {
  BAD_REQUEST: 400, DEV_ROLE_UNKNOWN: 400, IDEMPOTENCY_KEY_REQUIRED: 400, UNAUTHENTICATED: 401, FORBIDDEN: 403, FEATURE_DISABLED: 403, CREDENTIAL_REQUIRED: 403, NOT_FOUND: 404,
  VERSION_CONFLICT: 409, SLOT_UNAVAILABLE: 409, DUPLICATE: 409, INVALID_TRANSITION: 409, TERMINAL_STATE: 409, SIGNED_IMMUTABLE: 409, BASE_NOT_SIGNED: 409, CANNOT_START: 409,
  DISINFECTION_REQUIRED: 409, PACK_NOT_RELEASED: 409, PACK_EXPIRED: 409, PACK_ALREADY_USED: 409, PACK_RECALLED: 409, CYCLE_MISMATCH: 409, NO_POLICY_CONFIGURED: 409, BI_ALREADY_RECORDED: 409,
  MARKETPLACE_CLOSED: 409, CHAIR_UNAVAILABLE: 409, IDEMPOTENCY_KEY_REUSED: 409, NOT_A_BI_FAILURE: 409, ITEM_DONE: 409,
};
const status = (e: unknown) => (e instanceof DomainError ? STATUS[e.code] ?? 422 : 500);

interface Req { p: Principal; body: Rec; params: string[]; query: URLSearchParams; key: string }
type Rec = Record<string, any>;
interface Route { method: string; re: RegExp; auth: boolean; needsKey: boolean; h: (r: Req) => Promise<unknown> }

export function buildServer(app: App, tokens: TokenService, opts: { devLogin?: boolean } = {}): Server {
  const routes: Route[] = [];
  const add = (method: string, path: string, h: Route["h"], o: { auth?: boolean; read?: boolean } = {}) =>
    routes.push({ method, re: new RegExp(`^${path.replace(/:[a-zA-Z]+/g, "([^/]+)")}$`), auth: o.auth ?? true, needsKey: method !== "GET" && !o.read, h });
  const w = (path: string, h: Route["h"], method = "POST") => add(method, path, h);
  const r = (path: string, h: Route["h"], method = "GET") => add(method, path, h, { read: true });

  r("/v1/mobile/bootstrap", ({ p }) => app.mobileBootstrap(p));
  r("/v1/mobile/work-orders", ({ p }) => app.mobileWorkOrders(p));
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
  r("/v1/audit", ({ p }) => app.auditTrail(p, {}));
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
  add("GET", "/healthz", async () => ({ ok: true }), { auth: false });

  const send = (res: ServerResponse, code: number, payload: unknown) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(payload)); };
  const readBody = async (req: IncomingMessage): Promise<Rec> => {
    const chunks: Buffer[] = []; let size = 0;
    for await (const ch of req) { size += (ch as Buffer).length; if (size > 1_000_000) throw new DomainError("BAD_REQUEST", "body too large"); chunks.push(ch as Buffer); }
    if (!chunks.length) return {};
    try { const b = JSON.parse(Buffer.concat(chunks).toString()); if (b && typeof b === "object" && !Array.isArray(b)) return b; } catch { /* fall through */ }
    throw new DomainError("BAD_REQUEST", "body must be a JSON object");
  };
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://x");
      const route = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
      if (!route) return send(res, 404, { error: "NOT_FOUND", code: "NOT_FOUND" });
      // 1. authentication, before anything else (including the body)
      const p = route.auth ? tokens.verify(req.headers.authorization?.replace(/^Bearer /, "")) : (undefined as unknown as Principal);
      const body = await readBody(req);
      const key = String(req.headers["idempotency-key"] ?? "");
      if (route.needsKey && route.auth && !/^[A-Za-z0-9_.:~-]{8,120}$/.test(key)) throw new DomainError("IDEMPOTENCY_KEY_REQUIRED", "send an Idempotency-Key header (8 to 120 characters)");
      const out = await route.h({ p, body, params: route.re.exec(url.pathname)!.slice(1).map(decodeURIComponent), query: url.searchParams, key });
      send(res, 200, out);
    } catch (e) {
      const code = status(e);
      send(res, code, e instanceof DomainError ? { error: e.code, code: e.code, message: e.message, ...(e instanceof GateError ? e.details : {}) } : { error: "INTERNAL", code: "INTERNAL" });
      if (code === 500) console.error(e);
    }
  });
}
