/**
 * Versioned ports to the shared platform engines the Radiology Engine consumes (founder addendum, section 3).
 * The engine depends only on these interfaces; adapters (HTTP to Clinic, Pharmacy, Lab, Kiorex Pay, Passport, ...) are
 * written per environment and are NOT in this package. Each port has a version so a breaking change is explicit.
 * `existingImplementation` records where the capability lives today: nothing here is a new competing engine.
 */
export interface PortSpec { name: string; version: string; existingImplementation: string; status: "EXISTS_REUSE" | "EXISTS_EXTEND" | "NOT_BUILT_DEFINE_PORT" }

export const SHARED_ENGINE_PORTS: PortSpec[] = [
  { name: "PatientEngine", version: "1.0.0", existingImplementation: "Per-product patient registries + Kiorex Passport shared identity; integrated departments use the host organisation registry", status: "EXISTS_EXTEND" },
  { name: "IdentityAuthorizationEngine", version: "1.0.0", existingImplementation: "Kiorex Passport (OIDC), per-product RBAC, scope-of-practice (ADR-029)", status: "EXISTS_REUSE" },
  { name: "OrganizationEngine", version: "1.0.0", existingImplementation: "Tenant/organisation/branch per product; Organization.edition pattern (ADR-031)", status: "EXISTS_EXTEND" },
  { name: "ReferralEngine", version: "1.0.0", existingImplementation: "eRx snapshot/revocation/prescriber gate pattern (Clinic) reused; radiology referral in this package follows it", status: "EXISTS_EXTEND" },
  { name: "BookingEngine", version: "1.0.0", existingImplementation: "Clinic appointments + resource availability; Kiorex holds with Idempotency-Key", status: "EXISTS_EXTEND" },
  { name: "WorkflowEngine", version: "1.0.0", existingImplementation: "Typed state machines per domain (this package's state-machine.ts), no generic BPM engine", status: "EXISTS_REUSE" },
  { name: "PayEngine", version: "1.0.0", existingImplementation: "@kiorex/pay-contract + Kiorex Pay (ledger, PSP adapters, settlement)", status: "EXISTS_REUSE" },
  { name: "InventoryEngine", version: "1.0.0", existingImplementation: "Pharmacy/Lab inventory (lots, FEFO, POs, stock counts)", status: "EXISTS_EXTEND" },
  { name: "EquipmentEngine", version: "1.0.0", existingImplementation: "Lab analyzers + quality/maintenance module pattern", status: "EXISTS_EXTEND" },
  { name: "InsuranceEngine", version: "1.0.0", existingImplementation: "None; define port, build in Phase 1", status: "NOT_BUILT_DEFINE_PORT" },
  { name: "NotificationEngine", version: "1.0.0", existingImplementation: "KX-24 messaging adapters (mock mode until go-live)", status: "EXISTS_REUSE" },
  { name: "DocumentEngine", version: "1.0.0", existingImplementation: "Document storage and retention (KX-25), report PDFs with verification", status: "EXISTS_REUSE" },
  { name: "AIEngine", version: "1.0.0", existingImplementation: "Per-product AI gateway (KX-11): consent, quota, redaction, audit. Clinical AI disabled", status: "EXISTS_REUSE" },
  { name: "AnalyticsEngine", version: "1.0.0", existingImplementation: "Per-product analytics modules; Growth analytics definitions (KX-32)", status: "EXISTS_EXTEND" },
];

// ---- Minimal typed ports the domain code actually calls (grow as modules are built) ----
export interface PatientPort { /** Returns whether the presenting person is the referral's patient (proof method is the engine's concern). */ confirmIdentity(patientKey: string, proof: unknown): Promise<boolean>; findDuplicates(candidate: { patientKey: string }): Promise<string[]> }
export interface AuthorizationPort { can(actorId: string, permission: string, scope: { organizationId: string; branchId?: string; departmentId?: string }): Promise<boolean> }
export interface PayPort { createCharge(i: { idempotencyKey: string; organizationId: string; bookingId: string; amountMinor: number; currency: string }): Promise<{ chargeId: string }>; refund(i: { idempotencyKey: string; chargeId: string; amountMinor: number }): Promise<{ refundId: string }> }
/** `orgId` (additive) lets the application route by organisation (ADR-101 hub routing); adapters that do not need it ignore it. */
export interface NotificationPort { send(i: { idempotencyKey: string; recipientUserId: string; template: string; channel: "PUSH" | "SMS" | "PHONE_CALL" | "EMAIL"; data: Record<string, string>; orgId?: string }): Promise<{ delivered: boolean }> }
export interface ClockPort { now(): string }
