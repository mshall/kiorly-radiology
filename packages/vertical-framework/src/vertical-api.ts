/**
 * The `/vertical/v1` API Kiorex (patient app, web widget) calls on every vertical product (contracts 1.56.0 + 1.57.0, openapi kiorly-verticals.v1, fragment
 * 0.2.0), built once here (KVF 1.5) so Dental, Radiology and the Clinic's nurse and physio packs serve the same routes the same way: routing, input checks,
 * the organisation header, the flag check per route, response shapes limited to the declared fields, and the contract's error shape. The product supplies
 * the signature check (marketplace HMAC from @kiorex/contracts), which organisations a client may reach, its flags and one port per route it serves; a
 * route without a port answers 404 ROUTE_NOT_SERVED (for example plans in Radiology). Organisation-local patient keys only; never names or contacts.
 */
import { DomainError } from "./errors.ts";
import type { VerticalProduct } from "./vertical-features.ts";

export interface VerticalRequest { method: string; /** path after /vertical/v1, without the query */ path: string; query: URLSearchParams; headers: Record<string, string | string[] | undefined>; rawBody: string }
export interface VerticalResponse { status: number; body: unknown }
export interface VerticalCaller { clientKey: string }
export interface Provider { orgRef: string; name: string; nameAr?: string; area?: string; areaAr?: string; timezone: string; homeVisits: boolean }
export interface Service { serviceRef: string; name: string; nameAr?: string; durationMinutes: number; atHome: boolean; priceMinor: number | null; currency: string; depositMinor: number | null; selfBookable: boolean }
export interface Slot { startsAt: string; endsAt: string; clinicianRef?: string }
export interface FormDue { templateRef: string; version: number; kind: "INTAKE" | "CONSENT" | "QUESTIONNAIRE" | "OUTCOME"; title: string; titleAr?: string; dueBy?: string; reason: "BEFORE_VISIT" | "OUTCOME_CHECK" | "CONSENT"; lastSubmittedAt?: string; scores?: unknown[] }
export interface Hold { holdId: string; status: "HELD" | "CONFIRMED" | "EXPIRED" | "RELEASED"; expiresAt: string; bookingRef?: string; depositRequiredMinor?: number; currency?: string }
export interface HoldRequest { holdRef: string; product: VerticalProduct; orgRef: string; clinicianRef?: string; serviceRef: string; startsAt: string; endsAt: string; channel: "KIOREX_APP" | "WEB_WIDGET"; patientRef?: string }

export interface VerticalPorts {
  product: VerticalProduct;
  /** Verifies the request signature and names the client; throws (any error) when it does not verify. */
  authenticate(req: VerticalRequest): Promise<VerticalCaller>;
  /** Whether this client may reach this organisation (registered, connected, open to the marketplace). */
  reach(caller: VerticalCaller, orgRef: string): Promise<boolean>;
  /** The organisation's flag state (the product's own evaluation of the contracts catalogue). */
  featureOn(orgRef: string, flagKey: string): Promise<boolean>;
  /** Flag key per route family; defaults to `<product>.<feature>`. */
  flagKey?(feature: "online_booking" | "digital_forms" | "insurance_claims" | "plans" | "programmes" | "family_portal" | "feedback"): string;
  providers?(caller: VerticalCaller): Promise<Provider[]>;
  services?(orgRef: string, caller: VerticalCaller): Promise<Service[]>;
  slots?(orgRef: string, q: { serviceRef: string; from: string; to: string; clinicianRef?: string }, caller: VerticalCaller): Promise<Slot[]>;
  formsDue?(orgRef: string, patientRef: string, caller: VerticalCaller): Promise<FormDue[]>;
  createHold?(orgRef: string, h: HoldRequest, caller: VerticalCaller): Promise<Hold>;
  confirmHold?(orgRef: string, holdId: string, caller: VerticalCaller): Promise<Hold>;
  releaseHold?(orgRef: string, holdId: string, caller: VerticalCaller): Promise<void>;
  formTemplate?(orgRef: string, templateRef: string, caller: VerticalCaller): Promise<unknown>;
  submitForm?(orgRef: string, templateRef: string, body: Record<string, unknown>, caller: VerticalCaller): Promise<{ submissionId: string; answersSha256: string }>;
  eligibility?(orgRef: string, body: Record<string, unknown>, caller: VerticalCaller): Promise<unknown>;
  claim?(orgRef: string, claimId: string, caller: VerticalCaller): Promise<unknown>;
  plans?(orgRef: string, patientRef: string, caller: VerticalCaller): Promise<unknown[]>;
  acceptPlan?(orgRef: string, planRef: string, body: Record<string, unknown>, caller: VerticalCaller): Promise<unknown>;
  programmes?(orgRef: string, patientRef: string, caller: VerticalCaller): Promise<unknown[]>;
  logAdherence?(orgRef: string, programmeRef: string, body: Record<string, unknown>, idempotencyKey: string, caller: VerticalCaller): Promise<unknown>;
  familyView?(orgRef: string, patientRef: string, grantRef: string, caller: VerticalCaller): Promise<unknown>;
  /**
   * 1.63.0: an answer from the shared Kiorex survey page for the product's own survey (`surveyRef` from the sv1 token the product signed). The product checks
   * the survey belongs to the organisation, records it once (the same responseId replays as success; another answer throws ALREADY_ANSWERED) and keeps the
   * comment like any patient-written text.
   */
  recordSurveyResponse?(orgRef: string, surveyRef: string, r: { responseId: string; nps: number; comment?: string; answeredAt: string }, caller: VerticalCaller): Promise<{ recorded: boolean; replayed: boolean }>;
}

const err = (status: number, code: string, message: string, extra: Record<string, string> = {}): VerticalResponse => ({ status, body: { code, message, ...extra } });
const REF = /^[A-Za-z0-9_.:-]{1,128}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const header = (h: VerticalRequest["headers"], name: string) => { for (const [k, v] of Object.entries(h)) if (k.toLowerCase() === name.toLowerCase()) return (Array.isArray(v) ? v[0] : v)?.trim(); return undefined; };
/** Only the fields the contract declares (a product field never leaks into a response by accident); null is kept where the contract allows it (prices). */
const pick = <T extends object>(o: T, keys: readonly (keyof T)[]): Partial<T> => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]])) as Partial<T>;
const PROVIDER_KEYS = ["orgRef", "name", "nameAr", "area", "areaAr", "timezone", "homeVisits"] as const;
const SERVICE_KEYS = ["serviceRef", "name", "nameAr", "durationMinutes", "atHome", "priceMinor", "currency", "depositMinor", "selfBookable"] as const;
const SLOT_KEYS = ["startsAt", "endsAt", "clinicianRef"] as const;
const FORMDUE_KEYS = ["templateRef", "version", "kind", "title", "titleAr", "dueBy", "reason", "lastSubmittedAt", "scores"] as const;
const HOLD_KEYS = ["holdId", "status", "expiresAt", "bookingRef", "depositRequiredMinor", "currency"] as const;
/** Domain codes the ports raise -> HTTP status (contract: 400 input, 401 auth, 403 flag or reach, 404 unknown, 409 state). */
const STATUS: Record<string, number> = { ALREADY_ANSWERED: 409, INVALID_INPUT: 400, BAD_REQUEST: 400, ANSWER_REQUIRED: 400, SIGNATURE_REQUIRED: 400, GUARDIAN_REQUIRED: 400, NOT_FOUND: 404, FEATURE_DISABLED: 403, FORBIDDEN: 403 };

/** Handles one request under /vertical/v1. Never throws: every outcome is a status and a contract-shaped body. */
export async function handleVerticalRequest(req: VerticalRequest, ports: VerticalPorts): Promise<VerticalResponse> {
  let caller: VerticalCaller;
  try { caller = await ports.authenticate(req); } catch { return err(401, "UNAUTHENTICATED", "the request signature does not verify"); }
  const m = req.method.toUpperCase(); const parts = req.path.replace(/^\/+|\/+$/g, "").split("/");
  const flag = (f: Parameters<NonNullable<VerticalPorts["flagKey"]>>[0]) => ports.flagKey?.(f) ?? `${ports.product.toLowerCase()}.${f}`;
  const notServed = () => err(404, "ROUTE_NOT_SERVED", `${ports.product} does not serve ${m} /${parts.join("/")}`);
  let body: Record<string, unknown> = {};
  if (req.rawBody) { try { const b = JSON.parse(req.rawBody); if (!b || typeof b !== "object" || Array.isArray(b)) throw new Error(); body = b; } catch { return err(400, "INVALID_INPUT", "the body must be a JSON object"); } }
  /** The organisation of an organisation route: the header (required on 1.57.0 routes; on 1.56.0 routes the body's orgRef may name it), reachable, flag on. */
  async function org(feature: Parameters<typeof flag>[0], required: boolean, fallback?: unknown): Promise<string | VerticalResponse> {
    const o = header(req.headers, "X-Kiorly-Org-Ref") ?? (!required && typeof fallback === "string" ? fallback : undefined);
    if (!o || !REF.test(o) || o.length > 80) return err(400, "INVALID_INPUT", "X-Kiorly-Org-Ref is required");
    if (!(await ports.reach(caller, o))) return err(403, "ORG_NOT_REACHABLE", "this client may not reach that organisation");
    const key = flag(feature); if (!(await ports.featureOn(o, key))) return err(403, "FEATURE_DISABLED", `${key} is off for this organisation`, { key, scope: "org" });
    return o;
  }
  const run = async (f: () => Promise<VerticalResponse>): Promise<VerticalResponse> => {
    try { return await f(); } catch (e) {
      const code = (e as { code?: string }).code; if (e instanceof DomainError || (code && /^[A-Z_]+$/.test(code))) return err(STATUS[code!] ?? 409, code!, (e as Error).message);
      return err(500, "INTERNAL", "unexpected error");
    }
  };
  const p0 = parts[0], p1 = parts[1], p2 = parts[2], p3 = parts[3];
  // ---- 1.57.0 patient-side reads
  if (m === "GET" && p0 === "providers" && parts.length === 1) return run(async () => {
    if (!ports.providers) return notServed();
    const product = req.query.get("product"); if (product && product !== ports.product) return { status: 200, body: { items: [] } };
    const list = []; for (const p of await ports.providers!(caller)) if (await ports.featureOn(p.orgRef, flag("online_booking"))) list.push(pick(p, PROVIDER_KEYS));
    return { status: 200, body: { items: list } };
  });
  if (m === "GET" && p0 === "services" && parts.length === 1) return run(async () => {
    if (!ports.services) return notServed(); const o = await org("online_booking", true); if (typeof o !== "string") return o;
    return { status: 200, body: { items: (await ports.services!(o, caller)).map((s) => pick(s, SERVICE_KEYS)) } };
  });
  if (m === "GET" && p0 === "slots" && parts.length === 1) return run(async () => {
    if (!ports.slots) return notServed(); const o = await org("online_booking", true); if (typeof o !== "string") return o;
    const serviceRef = req.query.get("serviceRef") ?? "", from = req.query.get("from") ?? "", to = req.query.get("to") ?? "", clinicianRef = req.query.get("clinicianRef") ?? undefined;
    if (!REF.test(serviceRef) || !ISO.test(from) || !ISO.test(to) || !(Date.parse(to) > Date.parse(from)) || Date.parse(to) - Date.parse(from) > 31 * 86_400_000) return err(400, "INVALID_INPUT", "serviceRef, from and to (ISO, at most 31 days) are required");
    return { status: 200, body: { items: (await ports.slots!(o, { serviceRef, from: new Date(from).toISOString(), to: new Date(to).toISOString(), ...(clinicianRef ? { clinicianRef } : {}) }, caller)).map((s) => pick(s, SLOT_KEYS)) } };
  });
  if (p0 === "patients" && p1 && REF.test(p1) && parts.length === 3 && m === "GET") {
    if (p2 === "forms-due") return run(async () => { if (!ports.formsDue) return notServed(); const o = await org("digital_forms", true); if (typeof o !== "string") return o; return { status: 200, body: { items: (await ports.formsDue!(o, p1, caller)).map((f) => pick(f, FORMDUE_KEYS)) } }; });
    if (p2 === "plans") return run(async () => { if (!ports.plans) return notServed(); const o = await org("plans", true); if (typeof o !== "string") return o; return { status: 200, body: { items: await ports.plans!(o, p1, caller) } }; });
    if (p2 === "programmes") return run(async () => { if (!ports.programmes) return notServed(); const o = await org("programmes", true); if (typeof o !== "string") return o; return { status: 200, body: { items: await ports.programmes!(o, p1, caller) } }; });
    if (p2 === "family-view") return run(async () => { if (!ports.familyView) return notServed(); const o = await org("family_portal", true); if (typeof o !== "string") return o; const g = req.query.get("grantRef") ?? ""; if (!REF.test(g)) return err(400, "INVALID_INPUT", "grantRef is required"); return { status: 200, body: await ports.familyView!(o, p1, g, caller) }; });
  }
  if (m === "POST" && p0 === "programmes" && p1 && REF.test(p1) && p2 === "adherence" && parts.length === 3) return run(async () => {
    if (!ports.logAdherence) return notServed(); const o = await org("programmes", true); if (typeof o !== "string") return o;
    const key = header(req.headers, "Idempotency-Key") ?? ""; if (!/^[A-Za-z0-9_.:~-]{8,120}$/.test(key)) return err(400, "INVALID_INPUT", "Idempotency-Key is required");
    return { status: 201, body: await ports.logAdherence!(o, p1, body, key, caller) };
  });
  // ---- 1.56.0 routes (organisation header optional; the body's orgRef may name it)
  if (p0 === "holds") {
    if (m === "POST" && parts.length === 1) return run(async () => {
      if (!ports.createHold) return notServed(); const o = await org("online_booking", false, body.orgRef); if (typeof o !== "string") return o;
      const h = body as unknown as HoldRequest;
      if (!REF.test(String(h.holdRef ?? "")) || h.product !== ports.product || (h.orgRef !== undefined && h.orgRef !== o) || !REF.test(String(h.serviceRef ?? "")) || !ISO.test(String(h.startsAt ?? "")) || !ISO.test(String(h.endsAt ?? "")) || !["KIOREX_APP", "WEB_WIDGET"].includes(String(h.channel)) || (h.patientRef !== undefined && !REF.test(String(h.patientRef))))
        return err(400, "INVALID_INPUT", "holdRef, product, orgRef, serviceRef, startsAt, endsAt and channel are required (organisation-local patientRef only)");
      return { status: 201, body: pick(await ports.createHold!(o, { ...h, orgRef: o }, caller), HOLD_KEYS) };
    });
    if (m === "POST" && p1 && REF.test(p1) && p2 === "confirm" && parts.length === 3) return run(async () => { if (!ports.confirmHold) return notServed(); const o = await org("online_booking", false, body.orgRef); if (typeof o !== "string") return o; return { status: 200, body: pick(await ports.confirmHold!(o, p1, caller), HOLD_KEYS) }; });
    if (m === "DELETE" && p1 && REF.test(p1) && parts.length === 2) return run(async () => { if (!ports.releaseHold) return notServed(); const o = await org("online_booking", false); if (typeof o !== "string") return o; await ports.releaseHold!(o, p1, caller); return { status: 200, body: { holdId: p1, status: "RELEASED" } }; });
  }
  // ---- 1.63.0 shared survey page answers (organisation header required)
  if (p0 === "surveys" && p1 && p2 === "responses" && parts.length === 3 && m === "POST") return run(async () => {
    if (!ports.recordSurveyResponse) return notServed();
    if (!REF.test(p1) || p1.length > 64) return err(400, "INVALID_INPUT", "surveyRef is not valid");
    const o = await org("feedback", true); if (typeof o !== "string") return o;
    const extra = Object.keys(body).filter((k) => !["responseId", "nps", "comment", "answeredAt"].includes(k));
    if (extra.length) return err(400, "INVALID_INPUT", `unknown field ${extra[0]!.slice(0, 40)}`);
    if (typeof body.responseId !== "string" || body.responseId.length < 8 || body.responseId.length > 64) return err(400, "INVALID_INPUT", "responseId is 8 to 64 characters");
    if (!Number.isInteger(body.nps) || (body.nps as number) < 0 || (body.nps as number) > 10) return err(400, "INVALID_INPUT", "nps is an integer 0 to 10");
    if (body.comment !== undefined && (typeof body.comment !== "string" || body.comment.length > 1000)) return err(400, "INVALID_INPUT", "comment is up to 1000 characters");
    if (typeof body.answeredAt !== "string" || !Number.isFinite(Date.parse(body.answeredAt))) return err(400, "INVALID_INPUT", "answeredAt is a date-time");
    const r = await ports.recordSurveyResponse!(o, p1, { responseId: body.responseId, nps: body.nps as number, ...(typeof body.comment === "string" && body.comment.trim() ? { comment: body.comment } : {}), answeredAt: body.answeredAt }, caller);
    return { status: 200, body: { recorded: r.recorded, replayed: r.replayed } };
  });
  if (p0 === "forms" && p1 === "templates" && p2 && REF.test(p2)) {
    if (m === "GET" && parts.length === 3) return run(async () => { if (!ports.formTemplate) return notServed(); const o = await org("digital_forms", false); if (typeof o !== "string") return o; return { status: 200, body: await ports.formTemplate!(o, p2, caller) }; });
    if (m === "POST" && p3 === "submissions" && parts.length === 4) return run(async () => { if (!ports.submitForm) return notServed(); const o = await org("digital_forms", false, body.orgRef); if (typeof o !== "string") return o; return { status: 201, body: await ports.submitForm!(o, p2, body, caller) }; });
  }
  if (p0 === "plans" && p1 && REF.test(p1) && p2 === "acceptance" && m === "POST" && parts.length === 3) return run(async () => { if (!ports.acceptPlan) return notServed(); const o = await org("plans", false, body.orgRef); if (typeof o !== "string") return o; return { status: 200, body: await ports.acceptPlan!(o, p1, body, caller) }; });
  if (p0 === "insurance") {
    if (m === "POST" && p1 === "eligibility" && parts.length === 2) return run(async () => { if (!ports.eligibility) return notServed(); const o = await org("insurance_claims", false, body.orgRef); if (typeof o !== "string") return o; return { status: 200, body: await ports.eligibility!(o, body, caller) }; });
    if (m === "GET" && p1 === "claims" && p2 && REF.test(p2) && parts.length === 3) return run(async () => { if (!ports.claim) return notServed(); const o = await org("insurance_claims", false); if (typeof o !== "string") return o; return { status: 200, body: await ports.claim!(o, p2, caller) }; });
  }
  return err(404, "NOT_FOUND", "no such route");
}
