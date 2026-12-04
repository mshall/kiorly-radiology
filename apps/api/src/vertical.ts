import { verifyKiorlyRequest } from "@kiorex/contracts";
import { DomainError, selfBookingAllowed } from "@kiorly/radiology-domain";
import type { ModalityId } from "@kiorly/radiology-domain";
import { depositFor, handleVerticalRequest } from "@kiorly/vertical-framework";
import type { DepositPolicy, FormDue, Hold, Service, VerticalPorts, VerticalRequest } from "@kiorly/vertical-framework";
import type { Principal } from "./auth.ts";
import type { Deps } from "./deps.ts";
import { featureOn } from "./pacs-integration.ts";
import { getConfig } from "./setup.ts";

/**
 * Radiology on the shared `/vertical/v1` API (contracts 1.57.0; the router is KVF `handleVerticalRequest`, the same one Kiorly Dental serves). This file
 * binds the router to Radiology: the client registry and marketplace HMAC (@kiorex/contracts verifyKiorlyRequest, nonce replay refused), which centres a
 * client may reach (connected to Kiorex and open to the marketplace), the catalogue flags (featureOn), and one port per route Radiology serves: providers,
 * services, free 30-minute slots, booking holds (S01), forms due, form templates and submissions (S03), eligibility and claim status (S06). Plans,
 * programmes and the family view are not Radiology's (ROUTE_NOT_SERVED). Organisation-local patient keys only.
 */
export interface VerticalClient { clientKey: string; secret: string }
const SLOT_MIN = 30;
const KIND: Record<string, FormDue["kind"]> = { INTAKE: "INTAKE", MEDICAL_HISTORY: "INTAKE", QUESTIONNAIRE: "QUESTIONNAIRE", CONSENT: "CONSENT" };

export function verticalApi(d: Deps, app: { placeBookingHold: (p: Principal, i: Record<string, unknown>) => Promise<{ holdId: string; holdExpiresAt: string; depositRequiredMinor?: number; currency?: string }>;
  releaseBookingHold: (p: Principal, id: string) => Promise<unknown>; getBookingHold: (p: Principal, id: string) => Promise<{ state: string; holdExpiresAt: string; bookingRef?: string; serviceRef: string; resourceRef?: string; startsAt: string; endsAt: string; patientRef?: string; depositRequiredMinor?: number; currency?: string }>;
  createBooking: (p: Principal, i: Record<string, unknown>) => Promise<{ bookingId: string }>; bookingEvent: (p: Principal, id: string, ev: "confirm", key: string) => Promise<unknown>;
  submitFormFor: (p: Principal, ref: string, i: Record<string, unknown>) => Promise<{ submissionId: string; answersSha256: string }>; checkEligibility: (p: Principal, i: Record<string, unknown>) => Promise<unknown>;
  recordSurveyResponse: (orgId: string, surveyRef: string, r: { responseId: string; nps: number; comment?: string }) => Promise<{ recorded: boolean; replayed: boolean }>;
  recordProviderRating: (orgId: string, r: never) => Promise<{ recorded: boolean; ignored?: "DUPLICATE" | "STALE" }> }) {
  const { db } = d; const clients = new Map((d.verticalClients ?? []).map((c) => [c.clientKey, c.secret]));
  const seen = new Map<string, number>(); // nonce replay window (single instance; a shared store is a deployment item)
  const svc = (orgId: string, clientKey: string): Principal => ({ userId: `kiorex-vertical:${clientKey}`, orgId, role: "SERVICE", permissions: ["radiology.register", "radiology.view"], departmentIds: "*" } as Principal);
  const toHold = (h: { holdId?: string; state: string; holdExpiresAt: string; bookingRef?: string; depositRequiredMinor?: number; currency?: string }, id: string): Hold =>
    ({ holdId: h.holdId ?? id, status: h.state as Hold["status"], expiresAt: h.holdExpiresAt, ...(h.bookingRef ? { bookingRef: h.bookingRef } : {}), ...(h.depositRequiredMinor ? { depositRequiredMinor: h.depositRequiredMinor, currency: h.currency } : {}) });
  const ports: VerticalPorts = {
    product: "RADIOLOGY",
    async authenticate(r) {
      const key = String(Object.entries(r.headers).find(([k]) => k.toLowerCase() === "x-kiorly-client-key")?.[1] ?? ""); const secret = clients.get(key);
      if (!secret || !verifyKiorlyRequest({ headers: r.headers, method: r.method, path: `/vertical/v1${r.path}`, ...(r.rawBody ? { body: r.rawBody } : {}), secret }).ok) throw new Error("UNAUTHENTICATED");
      const nonce = String(Object.entries(r.headers).find(([k]) => k.toLowerCase() === "x-kiorly-nonce")?.[1] ?? ""); const now = Date.now();
      for (const [n, t] of seen) if (now - t > 10 * 60_000) seen.delete(n);
      if (!nonce || seen.has(`${key}:${nonce}`)) throw new Error("REPLAY"); seen.set(`${key}:${nonce}`, now);
      return { clientKey: key };
    },
    async reach(_c, orgRef) { return !!(await db.system((c) => c.query("select 1 from organizations where id=$1 and kiorex='CONNECTED' and marketplace_enabled", [orgRef]))).rowCount; },
    async featureOn(orgRef, key) { return db.tenant(orgRef, (c) => featureOn(c, orgRef, key)); },
    async providers() {
      return (await db.system((c) => c.query("select id, name, timezone from organizations where kiorex='CONNECTED' and marketplace_enabled order by name limit 500"))).rows.map((o) => ({ orgRef: o.id, name: o.name, timezone: o.timezone ?? "Africa/Cairo", homeVisits: false }));
    },
    async services(orgRef) {
      return db.tenant(orgRef, async (c) => {
        const allow = await getConfig<ModalityId[]>(c, orgRef, "walk_in_modalities", []); const dep = await getConfig<DepositPolicy>(c, orgRef, "booking_deposit", { kind: "NONE" });
        return (await c.query("select s.id, s.name_en, s.name_ar, s.modality, s.price_minor from services s join departments dp on dp.id=s.department_id where s.marketplace_enabled and dp.marketplace_enabled order by s.name_en")).rows
          .map((s): Service => ({ serviceRef: s.id, name: s.name_en, ...(s.name_ar ? { nameAr: s.name_ar } : {}), durationMinutes: SLOT_MIN, atHome: false, priceMinor: s.price_minor === null ? null : Number(s.price_minor), currency: "EGP",
            depositMinor: s.price_minor === null ? null : depositFor(Number(s.price_minor), dep) || null, selfBookable: selfBookingAllowed(s.modality, allow) }));
      });
    },
    async slots(orgRef, q) {
      return db.tenant(orgRef, async (c) => {
        const s = (await c.query("select s.modality, dp.branch_id from services s join departments dp on dp.id=s.department_id where s.id=$1 and s.marketplace_enabled and dp.marketplace_enabled", [q.serviceRef])).rows[0];
        if (!s) throw new DomainError("NOT_FOUND", "service");
        const eq = (await c.query("select id from equipment where branch_id=$1 and status='IN_SERVICE' and $2 = any(modalities) order by id", [s.branch_id, s.modality])).rows.map((r) => r.id as string);
        const busy = (await c.query("select equipment_id, lower(during) s, upper(during) e from equipment_slots where active and equipment_id = any($1) and during && tstzrange($2,$3)", [eq, q.from, q.to])).rows;
        const out: { startsAt: string; endsAt: string }[] = []; const step = SLOT_MIN * 60_000;
        for (let t = Math.ceil(Math.max(Date.parse(q.from), Date.parse(d.now()) + 3600_000) / step) * step; t + step <= Date.parse(q.to) && out.length < 500; t += step)
          if (eq.some((id) => !busy.some((b) => b.equipment_id === id && Date.parse(b.s) < t + step && Date.parse(b.e) > t))) out.push({ startsAt: new Date(t).toISOString(), endsAt: new Date(t + step).toISOString() });
        return out;
      });
    },
    async formsDue(orgRef, patientRef) {
      return db.tenant(orgRef, async (c) => {
        if (!(await c.query("select 1 from patients where patient_key=$1", [patientRef])).rowCount) throw new DomainError("NOT_FOUND", "patient");
        const next = (await c.query("select min(starts_at) t from bookings where patient_key=$1 and starts_at > $2 and state in ('REQUESTED','CONFIRMED')", [patientRef, d.now()])).rows[0]?.t;
        // KVF 1.10 wording (body) is not in the contracts form-template yet: such a form is filled at the centre, never offered in the app (the patient
        // would sign a digest covering text the app cannot show)
        const forms = (await c.query("select * from form_templates where org_id=$1 and status='PUBLISHED' and body is null", [orgRef])).rows;
        const out: FormDue[] = [];
        for (const f of forms) {
          const last = (await c.query("select template_version, submitted_at from form_submissions where org_id=$1 and patient_key=$2 and template_ref=$3 order by submitted_at desc limit 1", [orgRef, patientRef, f.template_ref])).rows[0];
          if (last && Number(last.template_version) === Number(f.version)) continue; // the current version is already filled
          out.push({ templateRef: f.template_ref, version: Number(f.version), kind: KIND[f.kind] ?? "INTAKE", title: f.title.en, titleAr: f.title.ar, reason: f.kind === "CONSENT" ? "CONSENT" : "BEFORE_VISIT",
            ...(next ? { dueBy: new Date(next).toISOString() } : {}), ...(last ? { lastSubmittedAt: new Date(last.submitted_at).toISOString() } : {}) });
        }
        return out;
      });
    },
    async createHold(orgRef, h, caller) {
      const p = svc(orgRef, caller.clientKey);
      const eq = await db.tenant(orgRef, async (c) => {
        const s = (await c.query("select s.modality, dp.branch_id from services s join departments dp on dp.id=s.department_id where s.id=$1 and s.marketplace_enabled", [h.serviceRef])).rows[0]; if (!s) throw new DomainError("NOT_FOUND", "service");
        const free = (await c.query("select e.id from equipment e where e.branch_id=$1 and e.status='IN_SERVICE' and $2 = any(e.modalities) and not exists (select 1 from equipment_slots x where x.equipment_id=e.id and x.active and x.during && tstzrange($3,$4)) order by e.id limit 1", [s.branch_id, s.modality, h.startsAt, h.endsAt])).rows[0];
        if (!free) throw new DomainError("SLOT_TAKEN", "this slot was just taken; choose another"); return free.id as string;
      });
      const r = await app.placeBookingHold(p, { serviceId: h.serviceRef, equipmentId: eq, start: h.startsAt, end: h.endsAt, channel: h.channel, sourceRef: h.holdRef, ...(h.patientRef ? { patientKey: h.patientRef } : {}) });
      return { holdId: r.holdId, status: "HELD", expiresAt: r.holdExpiresAt, ...(r.depositRequiredMinor ? { depositRequiredMinor: r.depositRequiredMinor, currency: r.currency } : {}) };
    },
    async confirmHold(orgRef, holdId, caller) {
      const p = svc(orgRef, caller.clientKey); const h = await app.getBookingHold(p, holdId);
      if (h.state === "CONFIRMED") return toHold(h, holdId);
      if (!h.patientRef) throw new DomainError("INVALID_INPUT", "a hold without a patient cannot be confirmed; hold again with the patient's reference");
      const b = await app.createBooking(p, { serviceId: h.serviceRef, patientKey: h.patientRef, equipmentId: h.resourceRef, start: h.startsAt, end: h.endsAt, holdId, channel: "KIOREX", bookingId: `kxv-${holdId}` });
      await app.bookingEvent(p, b.bookingId, "confirm", `kxv-confirm:${b.bookingId}`);
      return toHold(await app.getBookingHold(p, holdId), holdId);
    },
    async releaseHold(orgRef, holdId, caller) { await app.releaseBookingHold(svc(orgRef, caller.clientKey), holdId); },
    async formTemplate(orgRef, ref) {
      return db.tenant(orgRef, async (c) => {
        const f = (await c.query("select * from form_templates where org_id=$1 and template_ref=$2 and status='PUBLISHED' and body is null order by version desc limit 1", [orgRef, ref])).rows[0]; if (!f) throw new DomainError("NOT_FOUND", "form");
        return { templateRef: f.template_ref, version: Number(f.version), product: "RADIOLOGY", orgRef, kind: f.kind, title: f.title, fields: f.fields, requiresSignature: !!f.requires_signature, status: "PUBLISHED", authoredBy: "PROVIDER" };
      });
    },
    async submitForm(orgRef, ref, body, caller) {
      const withWording = await db.tenant(orgRef, async (c) => !!(await c.query("select 1 from form_templates where org_id=$1 and template_ref=$2 and status='PUBLISHED' and body is not null", [orgRef, ref])).rowCount);
      if (withWording) throw new DomainError("NOT_FOUND", "form");
      return app.submitFormFor(svc(orgRef, caller.clientKey), ref, { patientKey: body.patientRef, channel: "PATIENT_APP", answers: body.answers, ...(body.signature ? { signature: body.signature } : {}), ...(body.patientIsMinor ? { patientIsMinor: true } : {}) });
    },
    async eligibility(orgRef, body, caller) {
      const payer = (body.payer ?? {}) as Record<string, unknown>;
      return app.checkEligibility(svc(orgRef, caller.clientKey), { patientKey: body.patientRef, payerRef: payer.payerRef, planRef: payer.planRef, memberRef: payer.memberRef, ...(Array.isArray(body.serviceRefs) ? { serviceIds: body.serviceRefs } : {}) });
    },
    async recordProviderRating(orgRef, r) { return app.recordProviderRating(orgRef, r as never); },
    async recordSurveyResponse(orgRef, surveyRef, r) { return app.recordSurveyResponse(orgRef, surveyRef, r); },
    async claim(orgRef, claimId) {
      return db.tenant(orgRef, async (c) => { const r = (await c.query("select data from insurance_claims where org_id=$1 and id=$2", [orgRef, claimId])).rows[0]; if (!r) throw new DomainError("NOT_FOUND", "claim"); return r.data; });
    },
  };
  return { verticalRequest: (r: VerticalRequest) => handleVerticalRequest(r, ports) };
}
