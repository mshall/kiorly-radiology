import { createHash } from "node:crypto";
import { DomainError } from "@kiorly/radiology-domain";
import type { Principal } from "./auth.ts";
import type { Db } from "./db.ts";
import { audit } from "./db.ts";
import { flagOn } from "./pacs-integration.ts";
import type { ServiceCaller } from "./passport-token.ts";

/**
 * G-XP-01 (decision 2a-A): the signed partner API Kiorly calls, contract `@kiorly/contracts` 1.35.0 openapi/kiorly-radiology-partner.v1.openapi.json.
 * Every call is authenticated by a Passport client-credentials token (passport-token.ts, decision 2b-A) and every organisation is gated by the launch-locked
 * flag `radiology.partner_api` (default off), the CONNECTED Kiorly dimension and the four marketplace switches. Booking reuses the engine: the referral the centre
 * received through its inbox is accepted with the patient's consent token (MANUALLY_CONFIRMED, never attested), then booked as channel KIOREX and confirmed.
 * Ids and closed codes only: the patient is the per-centre Kiorly reference, never the Passport subject or any contact data.
 */
export const FLAG_PARTNER = "radiology.partner_api";
type Verify = (authorization: string | undefined, scope: string) => Promise<ServiceCaller>;
interface Engine {
  createBooking: (p: Principal, i: { bookingId?: string; serviceId: string; patientKey: string; equipmentId: string; start: string; end: string; referralId?: string; referralItemId?: string; channel?: "DIRECT" | "KIOREX"; holdId?: string }) => Promise<{ bookingId: string }>;
  bookingEvent: (p: Principal, bookingId: string, event: "confirm" | "cancel", key: string) => Promise<unknown>;
  acceptReferralIntake: (p: Principal, i: Record<string, unknown>) => Promise<{ referralId: string }>;
  deliverInbound: (p: Principal, i: { source?: unknown; event?: unknown }) => Promise<{ outcome: string; eventId: string }>;
  patientReport: (p: Principal, reportId: string) => Promise<{ document: Record<string, unknown>; imagesAvailable: boolean }>;
  placeBookingHold: (p: Principal, i: Record<string, unknown>) => Promise<{ holdId: string; holdExpiresAt: string; startsAt: string; endsAt: string; depositRequiredMinor?: number; currency?: string }>;
  releaseBookingHold: (p: Principal, holdId: string) => Promise<unknown>;
}
/** Fields of the sealed document Kiorly may show the patient (contract 1.36.0 ReportRead): never the name, date of birth or contact Radiology holds. */
const DOC_FIELDS = ["centreName", "accession", "modality", "procedure", "language", "technique", "findings", "impression", "versionNo", "kind", "signedBy", "signedAt", "contentHash", "verificationCode", "verifyUrl", "state"];
const SLOT_MIN = 30;
const svcPrincipal = (orgId: string, clientId: string): Principal => ({ userId: `kiorex:${clientId}`, orgId, role: "SERVICE", permissions: ["radiology.register", "radiology.view"], departmentIds: "*" } as Principal);
const str = (v: unknown, name: string, re = /^[A-Za-z0-9_.:-]{1,128}$/) => { if (typeof v === "string" && re.test(v)) return v; throw new DomainError("INVALID_INPUT", `${name} is missing or invalid`); };
const iso = (v: unknown, name: string) => { const s = str(v, name, /^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)$/); if (Number.isNaN(Date.parse(s))) throw new DomainError("INVALID_INPUT", `${name} is not a time`); return new Date(s).toISOString(); };
const STATUS: Record<string, string> = { REQUESTED: "REQUESTED", CONFIRMED: "CONFIRMED", CHECKED_IN: "CHECKED_IN", COMPLETED: "COMPLETED", CANCELLED: "CANCELLED", NO_SHOW: "NO_SHOW", RESCHEDULED: "CANCELLED", REJECTED: "CANCELLED" };

export function partnerApi(d: { db: Db; now: () => string }, engine: Engine, verify: Verify) {
  const { db } = d;
  /** The organisation and branch behind a facility, only when it is open to Kiorly (flag, connected, organisation and branch switches). */
  async function facility(facilityId: string) {
    const r = (await db.system((c) => c.query(`select b.id, b.org_id, b.name, o.timezone, o.kiorex, o.marketplace_enabled org_on, b.marketplace_enabled br_on from branches b join organizations o on o.id=b.org_id where b.id=$1`, [facilityId]))).rows[0];
    if (!r || r.kiorex !== "CONNECTED" || !r.org_on || !r.br_on) throw new DomainError("NOT_FOUND", "facility");
    if (!(await db.tenant(r.org_id, (c) => flagOn(c, r.org_id, FLAG_PARTNER)))) throw new DomainError("FEATURE_DISABLED", `${FLAG_PARTNER} is off for this organisation`);
    return r as { id: string; org_id: string; name: string; timezone: string | null };
  }
  async function services(orgId: string, branchId: string) {
    return db.tenant(orgId, async (c) => (await c.query(`select s.id, s.modality, s.code, s.name_en, s.name_ar, s.price_minor, s.marketplace_enabled svc_on, dp.marketplace_enabled dep_on
      from services s join departments dp on dp.id=s.department_id where dp.branch_id=$1 order by s.modality, s.code`, [branchId])).rows);
  }

  async function listFacilities(auth: string | undefined) {
    await verify(auth, "radiology.partner.read");
    const rows = (await db.system((c) => c.query(`select b.id, b.org_id, b.name, o.timezone, b.licence_no, to_char(b.licence_valid_until,'YYYY-MM-DD') licence_valid_until, b.radiation_licence_no, to_char(b.radiation_licence_valid_until,'YYYY-MM-DD') radiation_licence_valid_until from branches b join organizations o on o.id=b.org_id where o.kiorex='CONNECTED' and o.marketplace_enabled and b.marketplace_enabled order by b.org_id, b.name`))).rows;
    const out = [];
    for (const r of rows) {
      if (!(await db.tenant(r.org_id, (c) => flagOn(c, r.org_id, FLAG_PARTNER)))) continue;
      const mods = [...new Set((await services(r.org_id, r.id)).filter((s) => s.svc_on && s.dep_on).map((s) => s.modality as string))];
      if (mods.length) out.push({ facilityId: r.id, organizationId: r.org_id, name: r.name, timezone: r.timezone || "Africa/Cairo", modalities: mods,
        // contracts 1.39.0: licence evidence as the centre recorded it (absent when not recorded; never verified here)
        ...(r.licence_no ? { licenceNo: r.licence_no } : {}), ...(r.licence_valid_until ? { licenceValidUntil: r.licence_valid_until } : {}),
        ...(r.radiation_licence_no ? { radiationLicenceNo: r.radiation_licence_no } : {}), ...(r.radiation_licence_valid_until ? { radiationLicenceValidUntil: r.radiation_licence_valid_until } : {}) });
    }
    return out;
  }
  async function listServices(auth: string | undefined, facilityId: string) {
    await verify(auth, "radiology.partner.read"); const f = await facility(facilityId);
    return (await services(f.org_id, f.id)).map((s) => ({ serviceId: s.id, facilityId: f.id, modality: s.modality, code: s.code, nameEn: s.name_en, ...(s.name_ar ? { nameAr: s.name_ar } : {}), ...(s.price_minor != null ? { priceMinor: Number(s.price_minor) } : {}), currency: "EGP",
      switches: { organization: true, branch: true, department: !!s.dep_on, service: !!s.svc_on } }));
  }
  /** Free 30-minute slots on any in-service machine of the facility that performs the service's modality. Window at most 14 days, never in the past. */
  async function freeSlots(orgId: string, branchId: string, serviceId: string, from: string, to: string) {
    return db.tenant(orgId, async (c) => {
      const s = (await c.query("select s.modality, s.marketplace_enabled, dp.marketplace_enabled dep_on from services s join departments dp on dp.id=s.department_id where s.id=$1 and dp.branch_id=$2", [serviceId, branchId])).rows[0];
      if (!s) throw new DomainError("NOT_FOUND", "service");
      if (!s.marketplace_enabled || !s.dep_on) throw new DomainError("MARKETPLACE_CLOSED", "the service is not open to the marketplace");
      const eq = (await c.query("select id from equipment where branch_id=$1 and status='IN_SERVICE' and $2 = any(modalities) order by id", [branchId, s.modality])).rows.map((r) => r.id as string);
      const busy = (await c.query("select equipment_id, lower(during) s, upper(during) e from equipment_slots where active and equipment_id = any($1) and during && tstzrange($2,$3)", [eq, from, to])).rows;
      const out: { startsAt: string; endsAt: string; equipmentId: string }[] = [];
      const start = Math.max(Date.parse(from), Math.ceil(Date.parse(d.now()) / (SLOT_MIN * 60_000)) * SLOT_MIN * 60_000);
      for (let t = Math.ceil(start / (SLOT_MIN * 60_000)) * SLOT_MIN * 60_000; t + SLOT_MIN * 60_000 <= Date.parse(to) && out.length < 500; t += SLOT_MIN * 60_000) {
        const e = t + SLOT_MIN * 60_000; const freeEq = eq.find((id) => !busy.some((b) => b.equipment_id === id && Date.parse(b.s) < e && Date.parse(b.e) > t));
        if (freeEq) out.push({ startsAt: new Date(t).toISOString(), endsAt: new Date(e).toISOString(), equipmentId: freeEq });
      }
      return out;
    });
  }
  async function listSlots(auth: string | undefined, facilityId: string, q: { serviceId?: unknown; from?: unknown; to?: unknown }) {
    await verify(auth, "radiology.partner.read"); const f = await facility(facilityId);
    const from = iso(q.from, "from"), to = iso(q.to, "to");
    if (Date.parse(to) <= Date.parse(from) || Date.parse(to) - Date.parse(from) > 14 * 86_400_000) throw new DomainError("INVALID_INPUT", "the window must be positive and at most 14 days");
    return (await freeSlots(f.org_id, f.id, str(q.serviceId, "serviceId"), from, to)).map(({ startsAt, endsAt }) => ({ startsAt, endsAt }));
  }

  async function bookingBySource(orgId: string, sourceRef: string) {
    return (await db.tenant(orgId, (c) => c.query(`select b.id, b.state, b.service_id, b.modality, b.starts_at, b.ends_at, b.branch_id,
      (select v.state from exams e join reports r on r.exam_id=e.id join report_versions v on v.report_id=r.id and v.version_no=r.current_version where e.booking_id=b.id limit 1) report_state
      from bookings b where b.org_id=$1 and b.kiorex_source_ref=$2`, [orgId, sourceRef]))).rows[0];
  }
  const accepted = (b: Record<string, any>, sourceRef: string, created: boolean) => ({ bookingRef: b.id, sourceRef, status: b.state === "CONFIRMED" ? "CONFIRMED" : "REQUESTED", created });

  async function book(auth: string | undefined, body: Record<string, any>) {
    const caller = await verify(auth, "radiology.partner.book");
    const sourceRef = str(body?.sourceRef, "sourceRef", /^[A-Za-z0-9_.:-]{1,80}$/); const f = await facility(str(body?.facilityId, "facilityId"));
    const serviceId = str(body?.serviceId, "serviceId"); const at = iso(body?.slotStartsAt, "slotStartsAt");
    const kxRef = str(body?.patient?.kiorexPatientRef, "patient.kiorexPatientRef");
    const ref = body?.referral ?? {}; const referralId = str(ref.referralId, "referral.referralId"); const version = Number(ref.version);
    const digest = str(ref.digestSha256, "referral.digestSha256", /^[a-f0-9]{64}$/); const consentToken = typeof ref.consentToken === "string" && ref.consentToken.length <= 4000 ? ref.consentToken : "";
    if (!Number.isInteger(version) || version < 1 || !consentToken) throw new DomainError("INVALID_INPUT", "referral version and consent token are required");
    const prior = await bookingBySource(f.org_id, sourceRef); if (prior) return { status: 200, body: accepted(prior, sourceRef, false) };
    const p = svcPrincipal(f.org_id, caller.clientId);
    const patientKey = (await db.tenant(f.org_id, (c) => c.query("select patient_key from patients where kiorex_passport_ref=$1", [kxRef]))).rows[0]?.patient_key as string | undefined;
    if (!patientKey) throw new DomainError("PATIENT_NOT_LINKED", "the patient has not linked their Kiorly account with this centre");
    const intake = (await db.tenant(f.org_id, (c) => c.query("select source, version, digest_sha256, status from referral_intake where referral_id=$1 order by updated_at desc limit 1", [referralId.replace(/:v\d+$/, "")]))).rows[0];
    if (!intake) throw new DomainError("REFERRAL_REQUIRED", "the centre has not received this referral");
    if (intake.status !== "RECEIVED") throw new DomainError("REFERRAL_WITHDRAWN", "the referral was cancelled, replaced or its consent withdrawn");
    if (Number(intake.version) !== version || intake.digest_sha256 !== digest) throw new DomainError("REFERRAL_NOT_VALID", "the referral version or digest does not match what the centre received");
    // S01: booking a slot the app held first uses the hold's machine and time (the hold occupies that slot, so it is not "free" to anyone else)
    const holdId = body?.holdId === undefined ? undefined : str(body.holdId, "holdId");
    const held = holdId ? (await db.tenant(f.org_id, (c) => c.query("select equipment_id, starts_at, ends_at, service_id, state from booking_holds where org_id=$1 and id=$2", [f.org_id, holdId]))).rows[0] : undefined;
    if (holdId && (!held || held.service_id !== serviceId || new Date(held.starts_at).toISOString() !== at)) throw new DomainError("HOLD_MISMATCH", "the hold is not for this service and time");
    const slot = held ? { startsAt: new Date(held.starts_at).toISOString(), endsAt: new Date(held.ends_at).toISOString(), equipmentId: held.equipment_id as string }
      : (await freeSlots(f.org_id, f.id, serviceId, at, new Date(Date.parse(at) + SLOT_MIN * 60_000).toISOString())).find((s) => s.startsAt === at);
    if (!slot) throw new DomainError("SLOT_UNAVAILABLE", "that time is no longer available");
    const svc = (await db.tenant(f.org_id, (c) => c.query("select code from services where id=$1", [serviceId]))).rows[0];
    const local = await engine.acceptReferralIntake(p, { source: intake.source, referralId, patientKey, consentToken, procedureCode: svc.code, bodyRegion: "UNSPECIFIED" });
    const bookingId = `kx-${createHash("sha256").update(`${f.org_id}:${sourceRef}`).digest("hex").slice(0, 24)}`;
    try {
      await engine.createBooking(p, { bookingId, serviceId, patientKey, equipmentId: slot.equipmentId, start: slot.startsAt, end: slot.endsAt, referralId: local.referralId, referralItemId: "i1", channel: "KIOREX", ...(holdId ? { holdId } : {}) });
    } catch (e) { const again = await bookingBySource(f.org_id, sourceRef); if (again) return { status: 200, body: accepted(again, sourceRef, false) }; throw e; }
    await db.tenant(f.org_id, async (c) => { await c.query("update bookings set kiorex_source_ref=$2 where id=$1", [bookingId, sourceRef]); await audit(c, f.org_id, p.userId, "PARTNER_BOOKING_CREATED", "booking", bookingId, { sourceRef }); });
    await engine.bookingEvent(p, bookingId, "confirm", `kx-confirm:${bookingId}`);
    return { status: 201, body: accepted((await bookingBySource(f.org_id, sourceRef))!, sourceRef, true) };
  }

  /** S01: Kiorly holds a free slot for the patient while they finish booking in the app (radiology.online_booking, ON); 10 minutes unless asked for less. */
  async function hold(auth: string | undefined, body: Record<string, any>) {
    const caller = await verify(auth, "radiology.partner.book"); const f = await facility(str(body?.facilityId, "facilityId"));
    const serviceId = str(body?.serviceId, "serviceId"); const at = iso(body?.slotStartsAt, "slotStartsAt");
    const slot = (await freeSlots(f.org_id, f.id, serviceId, at, new Date(Date.parse(at) + SLOT_MIN * 60_000).toISOString())).find((s) => s.startsAt === at);
    if (!slot) throw new DomainError("SLOT_UNAVAILABLE", "that time is no longer available");
    const kxRef = body?.patient?.kiorexPatientRef === undefined ? undefined : str(body.patient.kiorexPatientRef, "patient.kiorexPatientRef");
    const patientKey = kxRef ? (await db.tenant(f.org_id, (c) => c.query("select patient_key from patients where kiorex_passport_ref=$1", [kxRef]))).rows[0]?.patient_key as string | undefined : undefined;
    const r = await engine.placeBookingHold(svcPrincipal(f.org_id, caller.clientId), { serviceId, equipmentId: slot.equipmentId, start: slot.startsAt, end: slot.endsAt, channel: body?.channel === "WEB_WIDGET" ? "WEB_WIDGET" : "KIOREX_APP",
      ...(patientKey ? { patientKey } : {}), ...(body?.holdMinutes !== undefined ? { holdMinutes: body.holdMinutes } : {}) });
    return { status: 201, body: { holdId: r.holdId, holdExpiresAt: r.holdExpiresAt, slotStartsAt: r.startsAt, slotEndsAt: r.endsAt, ...(r.depositRequiredMinor ? { depositRequiredMinor: r.depositRequiredMinor, currency: r.currency, depositCharged: false } : {}) } };
  }
  async function releaseHold(auth: string | undefined, facilityId: string, holdId: string) {
    const caller = await verify(auth, "radiology.partner.book"); const f = await facility(facilityId);
    return engine.releaseBookingHold(svcPrincipal(f.org_id, caller.clientId), str(holdId, "holdId"));
  }
  /** Finds the organisation that holds a Kiorly booking id among the organisations open to the partner API. */
  async function orgOfSource(sourceRef: string) {
    const r = (await db.system((c) => c.query("select org_id from bookings where kiorex_source_ref=$1", [sourceRef]))).rows;
    for (const x of r) if (await db.tenant(x.org_id, (c) => flagOn(c, x.org_id, FLAG_PARTNER))) return x.org_id as string;
    throw new DomainError("NOT_FOUND", "booking");
  }
  async function status(auth: string | undefined, sourceRefRaw: string) {
    await verify(auth, "radiology.partner.read"); const sourceRef = str(sourceRefRaw, "sourceRef", /^[A-Za-z0-9_.:-]{1,80}$/);
    const orgId = await orgOfSource(sourceRef); const b = (await bookingBySource(orgId, sourceRef))!;
    const exam = (await db.tenant(orgId, (c) => c.query("select state from exams where booking_id=$1", [b.id]))).rows[0]?.state as string | undefined;
    const st = b.report_state === "RELEASED" ? "REPORT_RELEASED" : exam && ["IN_PROGRESS", "ACQUIRED", "IMAGES_RECEIVED", "QC_PASSED"].includes(exam) && b.state === "CHECKED_IN" ? "IN_PROGRESS" : STATUS[b.state] ?? "REQUESTED";
    return { bookingRef: b.id, sourceRef, facilityId: b.branch_id, serviceId: b.service_id, modality: b.modality, status: st, startsAt: new Date(b.starts_at).toISOString(), endsAt: new Date(b.ends_at).toISOString() };
  }
  async function cancel(auth: string | undefined, sourceRefRaw: string) {
    const caller = await verify(auth, "radiology.partner.book"); const sourceRef = str(sourceRefRaw, "sourceRef", /^[A-Za-z0-9_.:-]{1,80}$/);
    const orgId = await orgOfSource(sourceRef); const b = (await bookingBySource(orgId, sourceRef))!;
    if (b.state === "CANCELLED") return { status: "CANCELLED" as const };
    const started = (await db.tenant(orgId, (c) => c.query("select 1 from exams where booking_id=$1 and state not in ('AWAITING_SCREENING','SCREENING_HOLD','IDENTITY_HOLD','SCREENED','SCHEDULED_ON_EQUIPMENT','CANCELLED')", [b.id]))).rowCount;
    if (started || !["REQUESTED", "CONFIRMED", "CHECKED_IN"].includes(b.state)) throw new DomainError("NOT_CANCELLABLE", "the examination has started or the booking is closed");
    await engine.bookingEvent(svcPrincipal(orgId, caller.clientId), b.id, "cancel", `kx-cancel:${b.id}`);
    return { status: "CANCELLED" as const };
  }
  // ---- 1.36.0: referral relay and released-report read-through ----
  /** Relays a contract event into one CONNECTED organisation's inbox (same inbox, dedupe, retry and dead letter as every inbound event). */
  async function relay(auth: string | undefined, body: Record<string, any>) {
    const caller = await verify(auth, "radiology.partner.inbox");
    const orgId = str(body?.organizationId, "organizationId"); if (body?.source !== "kiorex") throw new DomainError("INVALID_INPUT", "source must be kiorex");
    const org = (await db.system((c) => c.query("select kiorex from organizations where id=$1", [orgId]))).rows[0];
    if (!org || org.kiorex !== "CONNECTED") throw new DomainError("NOT_FOUND", "organisation");
    if (!(await db.tenant(orgId, (c) => flagOn(c, orgId, FLAG_PARTNER)))) throw new DomainError("FEATURE_DISABLED", `${FLAG_PARTNER} is off for this organisation`);
    const out = await engine.deliverInbound({ userId: `kiorex:${caller.clientId}`, orgId, role: "SERVICE", permissions: ["radiology.inbox.deliver"], departmentIds: "*" } as Principal, { source: "kiorex", event: body?.event });
    return { status: 202, body: out };
  }
  /** The patient linked by this per-centre reference in the facility's organisation; null when unknown (the list then answers [], never a 404). */
  async function linked(facilityId: unknown, marketplacePatientRef: string) {
    const f = await facility(str(facilityId, "facilityId")); const ref = str(marketplacePatientRef, "kiorexPatientRef");
    const key = (await db.tenant(f.org_id, (c) => c.query("select patient_key from patients where kiorex_passport_ref=$1", [ref]))).rows[0]?.patient_key as string | undefined;
    return { f, key };
  }
  async function patientReports(auth: string | undefined, kiorexPatientRef: string, facilityId: unknown) {
    await verify(auth, "radiology.partner.reports"); const { f, key } = await linked(facilityId, kiorexPatientRef); if (!key) return [];
    const rows = (await db.tenant(f.org_id, (c) => c.query(`select r.id report_id, v.version_no, v.state, e.accession, e.modality, e.branch_id, v.data->'seal'->>'signedAt' signed_at
      from reports r join exams e on e.id=r.exam_id join report_versions v on v.report_id=r.id and v.version_no=r.current_version where e.patient_key=$1 and v.state='RELEASED' order by signed_at desc nulls last`, [key]))).rows;
    return rows.map((r) => ({ reportId: r.report_id, versionNo: Number(r.version_no), state: "RELEASED", accession: r.accession, modality: r.modality, facilityId: r.branch_id, signedAt: r.signed_at ?? null }));
  }
  async function patientReportRead(auth: string | undefined, kiorexPatientRef: string, reportId: string, facilityId: unknown) {
    const caller = await verify(auth, "radiology.partner.reports"); const { f, key } = await linked(facilityId, kiorexPatientRef);
    if (!key) throw new DomainError("NOT_FOUND", "report");
    const out = await engine.patientReport({ userId: `kiorex:${caller.clientId}`, orgId: f.org_id, role: "PATIENT", patientKey: key, permissions: [], departmentIds: [] } as unknown as Principal, str(reportId, "reportId"))
      .catch((e) => { if (e instanceof DomainError && ["NOT_FOUND", "FORBIDDEN", "REPORT_NOT_RELEASED"].includes(e.code)) throw new DomainError("NOT_FOUND", "report"); throw e; });
    if (out.document.state !== "RELEASED") throw new DomainError("NOT_FOUND", "report");
    return { document: Object.fromEntries(DOC_FIELDS.filter((k) => out.document[k] !== undefined).map((k) => [k, out.document[k]])), imagesAvailable: false };
  }
  /**
   * OB-29 live Passport handshake (G-XP-01): Kiorly pings this with its client-credentials token while it checks a Connect request. The answer
   * proves the token, the audience and the scope are accepted here and says nothing about any centre except, when asked for one, whether it is
   * reachable through the partner API (connected to Kiorly and radiology.partner_api ON). No name, no data. Without a configured Passport trust
   * the verifier answers 503 PARTNER_API_NOT_CONFIGURED, as every partner route.
   */
  async function handshake(auth: string | undefined, orgRef?: string | null) {
    const caller = await verify(auth, "radiology.partner.read");
    let organisation: { reachable: boolean } | undefined;
    if (orgRef) {
      if (orgRef.length > 128) throw new DomainError("INVALID_INPUT", "orgRef is too long");
      const o = (await db.system((c) => c.query("select kiorex from organizations where id=$1", [orgRef]))).rows[0];
      organisation = { reachable: !!o && o.kiorex === "CONNECTED" && (await db.tenant(orgRef, (c) => flagOn(c, orgRef, FLAG_PARTNER))) };
    }
    return { contract: "kiorex.partner-handshake.v1", product: "RADIOLOGY", api: "partner/v1", clientId: caller.clientId, scopes: caller.scopes.filter((x) => x.startsWith("radiology.partner.")).sort(), serverTime: d.now(), ...(organisation ? { organisation } : {}) };
  }
  return { partnerHandshake: handshake, partnerHold: hold, partnerReleaseHold: releaseHold, partnerRelayEvent: relay, partnerPatientReports: patientReports, partnerPatientReport: patientReportRead, partnerListFacilities: listFacilities, partnerListServices: listServices, partnerListSlots: listSlots, partnerBook: book, partnerBookingStatus: status, partnerCancel: cancel };
}
