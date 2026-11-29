import type { VerticalManifest } from "../src/manifest.ts";

/**
 * NON-PRODUCTION reference vertical ("Home Physiotherapy", a future vertical from spec section 27).
 * Status SCAFFOLD: the resolver never makes it available, the registry-level tests assert it. It exists to prove that
 * a new vertical is a manifest plus domain logic, with booking, entitlements, catalogue and marketplace eligibility selected from shared capabilities.
 */
export const referenceVerticalManifest: VerticalManifest = {
  manifestSchemaVersion: 1,
  id: "reference-physio",
  displayName: { en: "Reference Physiotherapy (scaffold)", ar: "العلاج الطبيعي المرجعي (نموذج)" },
  version: "0.1.0",
  frameworkRange: ">=1.0.0 <2.0.0",
  status: "SCAFFOLD",
  organizationTypes: ["INDEPENDENT_ORGANIZATION", "INTEGRATED_DEPARTMENT"],
  countries: ["EG"],
  departmentTypes: ["physiotherapy"],
  permissions: [
    { key: "reference-physio.view", description: "View sessions" },
    { key: "reference-physio.book", description: "Book sessions" },
    { key: "reference-physio.manage", description: "Manage plans" },
  ],
  capabilities: ["patient-management", "staff-management", "organization-management", "branch-management", "department-management", "appointment-scheduling", "resource-scheduling", "service-catalog", "billing", "payments", "notifications", "marketplace-publishing", "audit-logging", "reporting", "subscription-management", "consent"],
  entitlements: [
    { key: "reference-physio.access", description: "Base access", plans: ["pro"] },
    { key: "reference-physio.marketplace", description: "Marketplace publishing", plans: ["pro"] },
  ],
  featureFlags: [
    { key: "reference-physio.enabled", description: "Master switch", defaultOn: false, launchLocked: true },
    { key: "reference-physio.marketplace", description: "Kiorex marketplace publishing", defaultOn: false, launchLocked: true },
  ],
  navigation: [{ id: "sessions", labelKey: "reference-physio.nav.sessions", route: "/physio/sessions", permission: "reference-physio.view" }],
  dashboardWidgets: [{ id: "todays-sessions", labelKey: "reference-physio.widget.today", permission: "reference-physio.view" }],
  serviceCatalogTypes: ["physio_session"],
  resourceTypes: ["treatment_room"],
  marketplace: { eligible: true, serviceTypes: ["physio_session"], requiresProviderVerification: true },
  integrations: [],
  configSchemas: [{ key: "reference-physio.session", description: "Session defaults", fields: { defaultMinutes: "number" } }],
  events: [{ name: "ReferencePhysioSessionCompleted", version: "1.0.0", description: "A session was completed (scaffold event)" }],
  reportingCapabilities: ["sessions_per_therapist"],
  dependsOn: [],
  safety: { clinicalAiDefault: "DISABLED", requiresCredentialedSignoff: false },
};
