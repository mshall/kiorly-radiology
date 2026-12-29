/** Branded provider portal rules (PASSPORT_SCALE_01 section 08), the same contract as the Clinic (kiorly-clinic PR #299, portal-profile.core.ts): validation, public projection, safe URLs. Pure. */
export const RESERVED_SLUGS = new Set(["admin", "api", "app", "www", "passport", "kiorly", "kiorly", "login", "portal", "static", "assets", "health", "status", "help", "support", "billing", "pay", "marketplace", "radiology", "healthz", "readyz", "metrics", "partner", "vertical"]);
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;

export function validateSlug(slug: string): { ok: true } | { ok: false; reason: "FORMAT" | "RESERVED" | "DOUBLE_HYPHEN" } {
  if (!SLUG_RE.test(slug)) return { ok: false, reason: "FORMAT" };
  if (slug.includes("--")) return { ok: false, reason: "DOUBLE_HYPHEN" };
  if (RESERVED_SLUGS.has(slug)) return { ok: false, reason: "RESERVED" };
  return { ok: true };
}

export const isHexColor = (v: string): boolean => /^#[0-9a-fA-F]{6}$/.test(v);

/** Contrast of white text on the brand colour; below 4.5 the portal falls back to the Kiorly default. */
export function contrastWithWhite(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const L = 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  return 1.05 / (L + 0.05);
}

export type PortalStatus = "DRAFT" | "PUBLISHED" | "UNPUBLISHED";
export type PortalService = { name: string; priceMinor: number | null; currency: string };
export type PortalRow = {
  slug: string; status: PortalStatus; displayName: string; primaryColor: string; logoAssetPath: string | null; poweredBy: boolean;
  services: PortalService[]; hours: string | null; directions: string | null; publicContact: string | null;
  allowedWidgetOrigins: string[]; internalNotes?: string; patientCount?: number;
};
export type PublicPortal = {
  slug: string; displayName: string;
  brand: { primaryColor: string; logo: string | null; poweredByKiorly: boolean };
  services: { name: string; price: { minor: number; currency: string } | null }[];
  hours: string | null; directions: string | null; contact: string | null;
};

/** Public projection: an explicit allow-list. A draft or unpublished portal has NO public projection (null). */
export function publicProjection(p: PortalRow): PublicPortal | null {
  if (p.status !== "PUBLISHED") return null;
  return {
    slug: p.slug, displayName: p.displayName,
    brand: { primaryColor: contrastWithWhite(p.primaryColor) >= 4.5 ? p.primaryColor : "#4338CA", logo: p.logoAssetPath, poweredByKiorly: p.poweredBy },
    services: p.services.map((s) => ({ name: s.name, price: s.priceMinor == null ? null : { minor: s.priceMinor, currency: s.currency } })),
    hours: p.hours, directions: p.directions, contact: p.publicContact,
  };
}
export const robotsFor = (status: PortalStatus): "index,follow" | "noindex,nofollow" => (status === "PUBLISHED" ? "index,follow" : "noindex,nofollow");

/** Return URLs must be https on a host the centre registered (or relative). Everything else becomes the portal root. */
export function safeReturnUrl(candidate: string | undefined, allowedHosts: readonly string[], fallback = "/"): string {
  if (!candidate) return fallback;
  if (candidate.startsWith("/") && !candidate.startsWith("//") && !candidate.includes("\\")) return candidate;
  try { const u = new URL(candidate); return u.protocol === "https:" && allowedHosts.includes(u.hostname) ? u.toString() : fallback; } catch { return fallback; }
}

export const ORIGIN_RE = /^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/;
export const widgetOriginAllowed = (origin: string | undefined, allowed: readonly string[]): boolean => !!origin && allowed.includes(origin);

/** Public QR / attribution payload: opaque slug and a source label only; never a person, a booking or a clinical term. */
export function publicQrUrl(base: string, slug: string, source: "branch" | "practitioner" | "poster" | "invoice" | "prescription" | "qr", branchCode?: string): string {
  const u = new URL(`/p/${slug}`, base);
  u.searchParams.set("s", source);
  if (branchCode && /^[A-Z0-9]{2,12}$/.test(branchCode)) u.searchParams.set("b", branchCode);
  return u.toString();
}

/** Input checks for the draft. Returns the first problem as a code, or null. */
export function validateProfileInput(i: { slug?: unknown; displayName?: unknown; primaryColor?: unknown; logoAssetPath?: unknown; hours?: unknown; directions?: unknown; publicContact?: unknown; services?: unknown; allowedWidgetOrigins?: unknown; returnHosts?: unknown }): string | null {
  if (typeof i.slug !== "string") return "PORTAL_SLUG_FORMAT";
  const v = validateSlug(i.slug.toLowerCase()); if (!v.ok) return `PORTAL_SLUG_${v.reason}`;
  if (typeof i.displayName !== "string" || !i.displayName.trim() || i.displayName.length > 120) return "PORTAL_NAME_INVALID";
  if (i.primaryColor !== undefined && (typeof i.primaryColor !== "string" || !isHexColor(i.primaryColor))) return "PORTAL_COLOR_INVALID";
  if (i.logoAssetPath != null && (typeof i.logoAssetPath !== "string" || !/^\/(?!\/)[^\s\\]{0,299}$/.test(i.logoAssetPath))) return "PORTAL_LOGO_INVALID";
  for (const [k, max] of [["hours", 300], ["directions", 500], ["publicContact", 120]] as const) { const x = (i as Record<string, unknown>)[k]; if (x != null && (typeof x !== "string" || x.length > max)) return "PORTAL_TEXT_INVALID"; }
  if (i.services !== undefined) {
    if (!Array.isArray(i.services) || i.services.length > 100) return "PORTAL_SERVICES_INVALID";
    for (const s of i.services as Record<string, unknown>[]) {
      if (!s || typeof s.name !== "string" || !s.name.trim() || s.name.length > 120) return "PORTAL_SERVICES_INVALID";
      if (s.priceMinor !== null && s.priceMinor !== undefined && (!Number.isInteger(s.priceMinor) || (s.priceMinor as number) < 0 || (s.priceMinor as number) > 100_000_000)) return "PORTAL_SERVICES_INVALID";
      if (typeof s.currency !== "string" || !/^[A-Z]{3}$/.test(s.currency)) return "PORTAL_SERVICES_INVALID";
    }
  }
  for (const k of ["allowedWidgetOrigins", "returnHosts"] as const) { const x = i[k]; if (x !== undefined && (!Array.isArray(x) || x.length > 20 || x.some((o) => typeof o !== "string"))) return "PORTAL_ORIGIN_INVALID"; }
  if ((i.allowedWidgetOrigins as string[] | undefined)?.some((o) => !ORIGIN_RE.test(o))) return "PORTAL_ORIGIN_INVALID";
  if ((i.returnHosts as string[] | undefined)?.some((h) => !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(h))) return "PORTAL_ORIGIN_INVALID";
  return null;
}
