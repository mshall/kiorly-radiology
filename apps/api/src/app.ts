import { onlinePaymentsApi } from "./online-payments.ts";
import { accountingApi } from "./accounting.ts";
import { subscriptionApi } from "./subscription.ts";
import { referenceApi } from "./reference-sync.ts";
import { selfSignupApi } from "./self-signup.ts";
import { financeIntelligenceApi } from "./finance-intelligence.ts";
import { storageOverviewApi } from "./storage-overview.ts";
import { fiApi } from "./fi.ts";
import { effectiveFlags } from "./pacs-integration.ts";
import { requirePermission as needPerm } from "./auth.ts";
import { setupApi } from "./setup.ts";
import { clinicalApi } from "./clinical.ts";
import { identityApi } from "./patient-identity.ts";
import { passportApi } from "./passport-scan.ts";
import { pacsIntegrationApi } from "./pacs-integration.ts";
import { driveIntegrationApi } from "./drive-integration.ts";
import { mobileApi } from "./mobile.ts";
import { risApi } from "./ris.ts";
import { auditChainApi } from "./audit-chain.ts";
import { inboxApi } from "./inbox.ts";
import { outboxApi } from "./outbox.ts";
import { commsApi } from "./comms.ts";
import { partnerApi } from "./partner.ts";
import { passportVerifier } from "./passport-token.ts";
import { safetyRulesApi } from "./safety-rules.ts";
import { queueApi } from "./queue.ts";
import { providerWiring } from "./providers.ts";
import { marketplaceConnectApi } from "./kiorly-connect.ts";
import type { Deps } from "./deps.ts";
import { staffSignIn } from "./staff-signin.ts";
import { credentialsApi } from "./credentials.ts";
import { followupsApi } from "./followups.ts";
import { priorsApi } from "./priors.ts";
import { holdsApi } from "./holds.ts";
import { verticalApi } from "./vertical.ts";
import { analyticsApi } from "./analytics.ts";
import { formsApi } from "./forms.ts";
import { dataProtectionApi } from "./data-protection.ts";
import { insuranceApi } from "./insurance.ts";
import { inventoryApi } from "./inventory.ts";
import { prepApi } from "./prep.ts";
import { selfCheckinApi } from "./self-checkin.ts";
import { engagementApi } from "./engagement.ts";
import { protocolsApi } from "./protocols.ts";
import { doseApi } from "./dose.ts";
import { equipmentApi } from "./equipment.ts";
import { accountantExportApi } from "./accountant-export.ts";
import { referrerApi } from "./referrer.ts";
import { outsideImportApi } from "./outside-import.ts";
import { reviewsApi } from "./reviews.ts";
import { terminologyApi } from "./terminology.ts";
import { reconciliationApi } from "./reconciliation.ts";
import { screeningProgrammeApi } from "./screening-programme.ts";
import { readingQueueApi } from "./reading-queue.ts";
import { passportPortalApi } from "./passport-portal/passport-portal.ts";

/** Application facade: one object, used by HTTP, workers and tests. No presentation logic lives here or above. */
export function buildApp(d0: Deps) {
  // ADR-101: every notification goes through one port; the hub routing decides per organisation (flag radiology.comms_via_hub OFF = the legacy notifier, unchanged)
  const comms = commsApi(d0);
  const d: Deps = { ...d0, notify: comms.hubRouted(d0.notify), commsMode: comms.commsMode };
  const setup = setupApi(d);
  const identity = identityApi(d);
  let issueImageAccess: (p: any, examId: string) => Promise<{ token: string; expiresInSeconds: number }> = async () => { throw new Error("not ready"); };
  const pacsInt = pacsIntegrationApi(d, { issueImageAccess: (p, id) => issueImageAccess(p, id) });
  const driveInt = driveIntegrationApi(d);
  // internal wiring: per-tenant PACS resolution and the report-release hooks (attach-back and Drive export are queued inside the release transaction, never sent from it)
  let ris: ReturnType<typeof risApi> | undefined;
  const prov = providerWiring(d);
  const wired: Deps = { ...d, providerWiring: prov, pacsFor: pacsInt.pacsFor, onReportReleased: async (c, p, r) => { await ris!.onReportReleased(c, p, r); await pacsInt.onReportReleased(c, p, r); await driveInt.driveOnReportReleased(c, p, r); } };
  const clinical = clinicalApi(wired);
  ris = risApi(d, { completeAcquisition: clinical.completeAcquisition });
  issueImageAccess = clinical.issueImageAccess;
  const { onReportReleased: _o, ...pacsPublic } = pacsInt; void _o;
  const { driveOnReportReleased: _d, ...drivePublic } = driveInt; void _d;
  const inbox = inboxApi(d);
  // WS5 Kiorly Pay online payments (flag radiology.kiorly_pay, off); a cancelled, rejected or no-show booking cancels its open intents at the gateway
  const online = onlinePaymentsApi(d);
  // E33 SaaS subscription on @kiorly/commerce-kernel; a Kiorly Pay callback for a renewal invoice goes to the kernel, never to the booking payments
  const subscription = subscriptionApi(d);
  const payCallback: typeof online.payCallback = async (raw, headers) => subscription.isRenewalEvent(raw) ? subscription.subscriptionRenewalCallback(raw, headers) as never : online.payCallback(raw, headers);
  let engagement: ReturnType<typeof engagementApi> | undefined;
  // S02: a cancellation offers the freed slot to the waitlist (never fails the cancellation)
  const bookingEvent: typeof clinical.bookingEvent = async (p, bookingId, event, key) => { const r = await clinical.bookingEvent(p, bookingId, event, key); if (["cancel", "reject", "mark_no_show"].includes(event)) await online.onlinePaymentCancelOpen(p.orgId, bookingId).catch(() => undefined); if (event === "cancel" && !r.replayed) await engagement?.offerFreedSlot(p.orgId, bookingId).catch(() => undefined); return r; };
  engagement = engagementApi(d, { createBooking: clinical.createBooking as never, bookingEvent: clinical.bookingEvent as never });
  // G-XP-01: the partner API for Kiorly, authenticated only by a Passport client-credentials token (fails closed when d.partnerTrust is absent)
  const holds = holdsApi(d);
  const partner = partnerApi(d, { placeBookingHold: holds.placeBookingHold as never, releaseBookingHold: holds.releaseBookingHold, createBooking: clinical.createBooking, bookingEvent: bookingEvent as never, acceptReferralIntake: inbox.acceptReferralIntake as never, deliverInbound: inbox.deliverInbound as never, patientReport: (p, id) => ris.patientReport(p, id) as never }, d.partnerVerify ?? passportVerifier(d.partnerTrust ?? null));
  const mobile = mobileApi(d.db, d.now);
  const mobileFacade = { mobileBootstrap: mobile.bootstrap, mobileDevOrgs: mobile.devOrgs, mobileDevLogin: (orgId: string, role: string) => mobile.devLogin(orgId, role, (pr) => d.tokens.sign(pr, 8 * 3600)) };
  const queue = queueApi(d);
  const checkin = selfCheckinApi(d, { bookingEvent: bookingEvent as never, queueJoin: queue.queueJoin as never });
  const forms = formsApi(d); const ins = insuranceApi(d);
  // contracts 1.57.0 /vertical/v1 (KVF router): Kiorly's patient-side reads and holds, forms and insurance status
  const vertical = verticalApi(d, { placeBookingHold: holds.placeBookingHold as never, releaseBookingHold: holds.releaseBookingHold, getBookingHold: holds.getBookingHold as never, createBooking: clinical.createBooking as never,
    bookingEvent: bookingEvent as never, submitFormFor: forms.submitFormFor as never, checkEligibility: ins.checkEligibility as never, recordSurveyResponse: (o, s, r) => engagement!.recordSurveyResponse(o, s, r), recordProviderRating: (o, r) => engagement!.recordProviderRating(o, r) });
  return { ...vertical, ...setup, passportSubOf: (orgId: string, userId: string): Promise<string | null> => d.db.tenant(orgId, async (c) => (await c.query("select passport_sub from staff_links where org_id=$1 and id=$2 and status<>'REVOKED'", [orgId, userId])).rows[0]?.passport_sub ?? null), ...clinical, bookingEvent, ...online, payCallback, ...subscription, ...mobileFacade, matchPatients: identity.matchPatients, ...passportApi(d, setup.registerPatientCore, identity.matchPatients), ...pacsPublic, ...drivePublic, ...ris, ...auditChainApi(d.db, { ...(d.auditSealMarginMs !== undefined ? { sealMarginMs: d.auditSealMarginMs } : {}) }), ...inbox, ...partner, ...outboxApi(d), receiveCommsStatus: comms.receiveCommsStatus, commsStore: comms.commsStore, ...safetyRulesApi(d), ...queue, ...checkin, ...engagement, ...protocolsApi(d), ...doseApi(d), ...equipmentApi(d, { reportBreakdown: clinical.reportBreakdown }), ...accountantExportApi(d), ...outsideImportApi({ ...d, providerWiring: prov }), ...screeningProgrammeApi(d), ...readingQueueApi(d), ...reviewsApi(d), ...terminologyApi(d), ...referenceApi(d), ...passportPortalApi(d), ...selfSignupApi(d, (p, i) => ris!.onboardOrganization(p, i as never)), features: async (p: import("./auth.ts").Principal) => { needPerm(p, "radiology.view"); return { flags: await d.db.tenant(p.orgId, (c) => effectiveFlags(c, p.orgId)) }; }, ...reconciliationApi(d), ...referrerApi(d, { releasedReportDocument: (o, r, a) => ris!.releasedReportDocument(o, r, a) }), providerSettings: prov.setProviderSettings, providerSettingsList: prov.listProviderSettings, providerPacsStudies: prov.providerPacsStudies, insuranceEligibility: prov.insuranceEligibility, insuranceClaim: prov.insuranceClaim, registerPushDevice: prov.registerPushDevice,
    /** staff links work without Passport (invite, list, revoke); the server passes its own Passport-configured instance (main.ts) */
    ...credentialsApi(d), ...followupsApi(d), ...priorsApi(d, { pacsFor: pacsInt.pacsFor as never }), ...holds, ...analyticsApi(d), ...financeIntelligenceApi(d), ...storageOverviewApi(d), ...accountingApi(d), ...fiApi(d), ...forms, ...dataProtectionApi(d), ...ins, ...inventoryApi(d), ...prepApi(d),
    ...marketplaceConnectApi(d),
    staffLinks: staffSignIn(d.db, d.tokens, {}) };
}
export type App = ReturnType<typeof buildApp>;
export type { Deps };
