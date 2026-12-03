import { onlinePaymentsApi } from "./online-payments.ts";
import { makeOp } from "./core.ts";
import type { Deps } from "./core.ts";
import { adminApi } from "./admin.ts";
import { chartsApi } from "./charts.ts";
import { plansApi } from "./plans.ts";
import { clinicOpsApi } from "./clinicops.ts";
import { mobileApi } from "./mobile.ts";
import { patientsApi } from "./patients.ts";
import { scheduleApi } from "./schedule.ts";
import { recordsApi } from "./records.ts";
import { moneyApi } from "./money.ts";
import { onboardingApi } from "./onboarding.ts";
import { serviceApi } from "./service.ts";
import { catalogApi } from "./catalog.ts";
import { listsApi } from "./lists.ts";
import { auditChainApi } from "./audit-chain.ts";
import { queueApi } from "./queue.ts";
import { providerApi } from "./providers.ts";
import { inboxApi } from "./inbox.ts";
import { outboxApi } from "./outbox.ts";
import { dentalComms } from "./comms.ts";

/** Application facade: one object, used by HTTP, workers and tests. Every rule lives in @kiorly/dental-domain; this layer gates, persists and records. */
export function buildApp(d: Deps) {
  const op = makeOp(d);
  const prov = providerApi(d, op); const admin = adminApi(d, op); const records = recordsApi(d, op, prov.scanUpload);
  const onboarding = onboardingApi(d, op, admin, records);
  const comms = dentalComms(d);
  return { ...onlinePaymentsApi(d, op), receiveCommsStatus: comms.receiveCommsStatus, commsStore: comms.commsStore, ...inboxApi(d), ...outboxApi(d), ...admin, ...chartsApi(op), plans: plansApi(op), ...clinicOpsApi(d, op), ...mobileApi(d), ...patientsApi(op), ...scheduleApi(d, op), ...records, ...moneyApi(op), ...onboarding, ...serviceApi(op), ...catalogApi(op), ...listsApi(op), ...auditChainApi(d.db, op, { ...(d.auditSealMarginMs !== undefined ? { sealMarginMs: d.auditSealMarginMs } : {}) }), ...queueApi(op), providerSettings: prov.providerSettings, providerSettingsList: prov.providerSettingsList, providerEligibility: prov.providerEligibility, providerClaimSubmit: prov.providerClaimSubmit };
}
export type App = ReturnType<typeof buildApp>;
export type { Deps };
