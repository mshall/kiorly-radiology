/**
 * Shared capability catalogue (spec 4.2). A capability is a reusable platform feature a vertical CONSUMES.
 * `owner` names the existing engine that provides it today; the framework never re-implements them (no duplicate engines).
 * `marketplaceFacing` capabilities only operate when the vertical is Kiorex connected (see operating-mode.ts).
 */
export const CAPABILITY_CATALOGUE = {
  "patient-management": { owner: "Patient registry per product + Kiorly Passport shared identity", marketplaceFacing: false },
  "staff-management": { owner: "Product staff/RBAC", marketplaceFacing: false },
  "organization-management": { owner: "Product tenant/organisation", marketplaceFacing: false },
  "branch-management": { owner: "Product branches", marketplaceFacing: false },
  "department-management": { owner: "Organisation hierarchy (department is NOT a tenant)", marketplaceFacing: false },
  "appointment-scheduling": { owner: "Booking engine (Clinic is system of record for its appointments, ADR-005)", marketplaceFacing: false },
  "resource-scheduling": { owner: "Booking engine resources", marketplaceFacing: false },
  "service-catalog": { owner: "Service catalogue per product + national reference catalogues (ADR-063)", marketplaceFacing: false },
  "digital-orders": { owner: "Healthcare order engine (Clinic ClinicalOrder, Lab order)", marketplaceFacing: false },
  "digital-referrals": { owner: "Referral verification pattern from eRx/Lab (snapshot, hash, revocation, prescriber gate)", marketplaceFacing: false },
  "clinical-documentation": { owner: "Product documentation + versioned reports", marketplaceFacing: false },
  "inventory-management": { owner: "Inventory engine (Pharmacy/Lab FEFO lots)", marketplaceFacing: false },
  "equipment-management": { owner: "Equipment registry (Lab analyzers, Quality module pattern)", marketplaceFacing: false },
  "billing": { owner: "Product invoices", marketplaceFacing: false },
  "payments": { owner: "Kiorly Pay (@kiorex/pay-contract, Kiorly Pay)", marketplaceFacing: false },
  "insurance": { owner: "Insurance engine (not built; Phase 1)", marketplaceFacing: false },
  "accounting": { owner: "Export only (no tax-authority reporting, ADR-011)", marketplaceFacing: false },
  "notifications": { owner: "Notification and communication engine (KX-24, mocked providers)", marketplaceFacing: false },
  "marketplace-publishing": { owner: "Kiorly marketplace integration via HMAC REST + outbox", marketplaceFacing: true },
  "secure-documents": { owner: "Document storage and retention (KX-25)", marketplaceFacing: false },
  "audit-logging": { owner: "Product audit log", marketplaceFacing: false },
  "reporting": { owner: "Analytics module per product", marketplaceFacing: false },
  "ai-integration": { owner: "Per-product AI gateway (KX-11); clinical AI stays disabled", marketplaceFacing: false },
  "subscription-management": { owner: "Subscription/entitlement kernel (kernel-adapter)", marketplaceFacing: false },
  "consent": { owner: "Consent engine (PatientConsent, record share consent)", marketplaceFacing: false },
  "patient-results-access": { owner: "Kiorly vault / patient portal", marketplaceFacing: true },
  // KVF 1.2 (ADR dental golden path): reusable primitives that a second vertical needed; the owner is the KVF module plus the
  // engine that already does the I/O. The vertical keeps its own chart schema, plan rules and work-order types.
  "specialty-charting": { owner: "KVF charting.ts (versioned, sealed site-keyed chart snapshots and comparison); each vertical owns its chart schema", marketplaceFacing: false },
  "multi-session-plans": { owner: "KVF plans.ts (phased, multi-session plan items with dependencies); Clinic AppointmentSeries books the sessions", marketplaceFacing: false },
  "external-work-orders": { owner: "KVF work-orders.ts (lifecycle for work made by an outside vendor, remakes, due dates); Pay engine settles vendor bills", marketplaceFacing: false },
  "diagnostic-imaging": { owner: "Kiorly Radiology engine (KRE): RadiologyReferral contracts, PacsAdapter, outbound-only edge gateway", marketplaceFacing: false },
} as const;

export type CapabilityId = keyof typeof CAPABILITY_CATALOGUE;
export const CAPABILITY_IDS = Object.keys(CAPABILITY_CATALOGUE) as CapabilityId[];
export function isCapabilityId(x: string): x is CapabilityId {
  return Object.prototype.hasOwnProperty.call(CAPABILITY_CATALOGUE, x);
}
