import type { CapabilityId } from "./capabilities.ts";

export const FRAMEWORK_VERSION = "1.0.0";
export const MANIFEST_SCHEMA_VERSION = 1;

/** SCAFFOLD: reference/demo, never enabled. BUILD: in development, flags default off. BETA: pilot tenants only. GA: generally available. */
export type VerticalStatus = "SCAFFOLD" | "BUILD" | "BETA" | "GA";
export type OrganizationType = "INDEPENDENT_ORGANIZATION" | "INTEGRATED_DEPARTMENT";
/** Honest integration status: nothing is "VALIDATED" without recorded evidence (spec 5, 26). */
export type ValidationStatus = "NOT_VALIDATED" | "SIMULATED" | "PROTOCOL_TESTED" | "HARDWARE_VALIDATED";

export interface Localised { en: string; ar: string }
export interface PermissionDef { key: string; description: string }
export interface EntitlementDef { key: string; description: string; plans: string[] }
export interface FeatureFlagDef {
  key: string;
  description: string;
  defaultOn: boolean;
  /** Needs gate evidence before it can be on in production (ADR-024). */
  launchLocked: boolean;
}
export interface NavItem { id: string; labelKey: string; route: string; permission: string }
export interface WidgetDef { id: string; labelKey: string; permission: string }
export interface IntegrationReq { id: string; kind: string; required: boolean; validationStatus: ValidationStatus }
export interface ConfigSchemaDef { key: string; description: string; fields: Record<string, "string" | "number" | "boolean" | "string[]"> }
export interface EventDef { name: string; version: string; description: string }
export interface DependencyDef { vertical: string; range: string }

export interface VerticalManifest {
  manifestSchemaVersion: number;
  id: string;
  displayName: Localised;
  version: string;
  /** Range of framework versions this vertical works with. */
  frameworkRange: string;
  status: VerticalStatus;
  organizationTypes: OrganizationType[];
  /** ISO 3166 alpha-2 codes, or ["*"] meaning "any country the platform has launched" (still subject to market flags). */
  countries: string[];
  departmentTypes: string[];
  permissions: PermissionDef[];
  capabilities: CapabilityId[];
  entitlements: EntitlementDef[];
  featureFlags: FeatureFlagDef[];
  navigation: NavItem[];
  dashboardWidgets: WidgetDef[];
  serviceCatalogTypes: string[];
  resourceTypes: string[];
  marketplace: { eligible: boolean; serviceTypes: string[]; requiresProviderVerification: boolean };
  integrations: IntegrationReq[];
  configSchemas: ConfigSchemaDef[];
  events: EventDef[];
  reportingCapabilities: string[];
  dependsOn: DependencyDef[];
  safety: {
    /** Clinical AI is never on by default; the validator rejects anything else. */
    clinicalAiDefault: "DISABLED";
    requiresCredentialedSignoff: boolean;
  };
}
