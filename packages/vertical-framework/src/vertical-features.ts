/**
 * World-class vertical features (KVF 1.4, gap table rows S01, S02, S03, S05, S09, S11, S21, S23; contracts 1.56.0 flag catalogue).
 * One name per feature; the flag key is `<vertical>.<feature>` for Dental, Radiology, Pharmacy and Nurse, and `clinic.physio_<feature>` for physiotherapy,
 * which lives in the Kiorly Clinic as `pack_physio` (the contracts catalogue scopes it with orgScope). Flag state is evaluated by the product with the
 * contracts evaluator (EvalContext edition and packs); this file only names the keys, so it has no dependency.
 */
export type VerticalProduct = "DENTAL" | "RADIOLOGY" | "PHARMACY" | "NURSE" | "PHYSIO" | "CLINIC";
export const VERTICAL_PRODUCTS: readonly VerticalProduct[] = ["DENTAL", "RADIOLOGY", "PHARMACY", "NURSE", "PHYSIO", "CLINIC"];

export const WORLD_CLASS_FEATURES = {
  S01: "online_booking", S02: "waitlist", S03: "digital_forms", S05: "instalments", S09: "analytics", S11: "equipment", S21: "referrer_portal", S23: "self_checkin",
} as const;
export type WorldClassRow = keyof typeof WORLD_CLASS_FEATURES;
export type WorldClassFeature = (typeof WORLD_CLASS_FEATURES)[WorldClassRow];

/** Which verticals the gap table gives each row (contracts 1.56.0 has a flag for each pair). */
export const FEATURE_VERTICALS: Readonly<Record<WorldClassFeature, readonly VerticalProduct[]>> = {
  online_booking: ["DENTAL", "RADIOLOGY", "NURSE", "PHYSIO"],
  waitlist: ["DENTAL", "RADIOLOGY", "PHYSIO"],
  digital_forms: ["DENTAL", "RADIOLOGY", "PHARMACY", "NURSE", "PHYSIO"],
  instalments: ["DENTAL", "NURSE", "PHYSIO"],
  analytics: ["DENTAL", "RADIOLOGY", "PHARMACY", "NURSE", "PHYSIO"],
  equipment: ["DENTAL", "RADIOLOGY", "PHYSIO"],
  referrer_portal: ["DENTAL", "RADIOLOGY", "PHYSIO"],
  self_checkin: ["DENTAL", "RADIOLOGY", "PHYSIO"],
};

/** The contracts flag key for a feature in a vertical, or null when the gap table does not give that vertical the feature. */
export function verticalFeatureFlag(product: VerticalProduct, feature: WorldClassFeature): string | null {
  if (!FEATURE_VERTICALS[feature].includes(product)) return null;
  if (product === "PHYSIO") return `clinic.physio_${feature}`;
  if (product === "CLINIC") return null;
  return `${product.toLowerCase()}.${feature}`;
}
