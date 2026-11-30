import type { VerticalManifest } from "./manifest.ts";

export interface ScaffoldInput {
  id: string;
  nameEn: string;
  nameAr: string;
  capabilities: string[];
  marketplaceServiceType?: string;
}

/** Renders the standard file set for a new vertical. Pure: returns path -> content; the CLI writes it. Status is always SCAFFOLD, flags always off. */
export function renderVerticalScaffold(i: ScaffoldInput): Record<string, string> {
  const camel = i.id.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
  const svc = i.marketplaceServiceType ?? `${i.id}_visit`;
  const caps = JSON.stringify(i.capabilities);
  // KVF 1.2 fix: consuming ai-integration requires an AI flag (validator rule AI_FLAG); 1.1 emitted a manifest that failed validation.
  const aiFlag = i.capabilities.includes("ai-integration") ? `\n    { key: "${i.id}.ai", description: "AI assistants (non-diagnostic); clinical AI stays disabled", defaultOn: false, launchLocked: true },` : "";
  const manifest = `import type { VerticalManifest } from "@kiorly/vertical-framework";

export const ${camel}Manifest: VerticalManifest = {
  manifestSchemaVersion: 1,
  id: ${JSON.stringify(i.id)},
  displayName: { en: ${JSON.stringify(i.nameEn)}, ar: ${JSON.stringify(i.nameAr)} },
  version: "0.1.0",
  frameworkRange: ">=1.0.0 <2.0.0",
  status: "SCAFFOLD",
  organizationTypes: ["INDEPENDENT_ORGANIZATION", "INTEGRATED_DEPARTMENT"],
  countries: ["EG"],
  departmentTypes: [${JSON.stringify(i.id)}],
  permissions: [
    { key: "${i.id}.view", description: "View ${i.nameEn} records" },
    { key: "${i.id}.manage", description: "Manage ${i.nameEn} records" },
  ],
  capabilities: ${caps} as VerticalManifest["capabilities"],
  entitlements: [{ key: "${i.id}.access", description: "Base access to ${i.nameEn}", plans: [] }],
  featureFlags: [
    { key: "${i.id}.enabled", description: "Master switch", defaultOn: false, launchLocked: true },
    { key: "${i.id}.marketplace", description: "Kiorex marketplace publishing", defaultOn: false, launchLocked: true },${aiFlag}
  ],
  navigation: [{ id: "home", labelKey: "${i.id}.nav.home", route: "/${i.id}", permission: "${i.id}.view" }],
  dashboardWidgets: [],
  serviceCatalogTypes: [${JSON.stringify(svc)}],
  resourceTypes: [],
  marketplace: { eligible: ${i.capabilities.includes("marketplace-publishing")}, serviceTypes: [${JSON.stringify(svc)}], requiresProviderVerification: true },
  integrations: [],
  configSchemas: [],
  events: [],
  reportingCapabilities: [],
  dependsOn: [],
  safety: { clinicalAiDefault: "DISABLED", requiresCredentialedSignoff: true },
};
`;
  const test = `import test from "node:test";
import { runConformance } from "@kiorly/vertical-framework";
import { ${camel}Manifest } from "../src/manifest.ts";

test("${i.id} passes the standard vertical conformance suite", () => {
  const r = runConformance(${camel}Manifest);
  if (!r.passed) throw new Error(r.failures.join("\\n"));
});
`;
  return {
    [`packages/${i.id}-domain/src/manifest.ts`]: manifest,
    [`packages/${i.id}-domain/src/index.ts`]: `export * from "./manifest.ts";\n// Domain-specific logic goes here. Platform capabilities are consumed, never re-implemented.\n`,
    [`packages/${i.id}-domain/test/conformance.test.ts`]: test,
    [`packages/${i.id}-domain/package.json`]: JSON.stringify({ name: `@kiorly/${i.id}-domain`, version: "0.1.0", private: true, type: "module", main: "src/index.ts", dependencies: { "@kiorly/vertical-framework": "*" }, scripts: { test: 'node --test "test/*.test.ts"' } }, null, 2) + "\n",
  };
}

export type { VerticalManifest };
