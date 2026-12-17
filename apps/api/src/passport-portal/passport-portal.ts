import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission } from "../auth.ts";
import type { Principal } from "../auth.ts";
import { audit } from "../db.ts";
import type { Db } from "../db.ts";
import { featureOn, requireFeature } from "../pacs-integration.ts";
import { publicProjection, SLUG_RE, validateProfileInput, type PortalRow, type PortalService, type PublicPortal } from "./portal-profile.core.ts";

/**
 * PASSPORT_SCALE_01 ps-09 (section 08): the branded public page of an imaging centre. Same contract as the Clinic (PR #299): a DRAFT is created first, only a
 * PUBLISHED profile has a public projection, and flag radiology.passport_portal_v1 (launch-locked, OFF) makes the public read answer exactly like an unknown slug.
 * The profile lives in the centre's own tenant row (organisation id); there is no second identity or slug store. Nothing here sends a message.
 */
export const PASSPORT_PORTAL_FLAG = "radiology.passport_portal_v1";

const toRow = (r: Record<string, any>): PortalRow => ({ slug: r.slug, status: r.status, displayName: r.display_name, primaryColor: r.primary_color, logoAssetPath: r.logo_asset_path, poweredBy: r.powered_by, services: r.services as PortalService[], hours: r.hours, directions: r.directions, publicContact: r.public_contact, allowedWidgetOrigins: r.allowed_widget_origins });
const staffView = (r: Record<string, any>) => ({ ...toRow(r), returnHosts: r.return_hosts, publishedAt: r.published_at });

export function passportPortalApi(d: { db: Db; now: () => string }) {
  const { db } = d;

  async function getPortal(p: Principal) {
    requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, PASSPORT_PORTAL_FLAG);
      const r = (await c.query("select * from passport_portal_profiles where org_id=$1", [p.orgId])).rows[0];
      return r ? staffView(r) : null;
    });
  }

  /** Create or update the profile. A first call provisions an unpublished DRAFT; an edit keeps the current status. */
  async function upsertPortal(p: Principal, input: Record<string, any>) {
    requirePermission(p, "radiology.admin");
    const bad = validateProfileInput(input); if (bad) throw new DomainError("INVALID_INPUT", `${bad}: the portal profile is not valid`);
    const slug = String(input.slug).toLowerCase();
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, PASSPORT_PORTAL_FLAG);
      try {
        const r = (await c.query(
          `insert into passport_portal_profiles (org_id, slug, display_name, primary_color, logo_asset_path, hours, directions, public_contact, services, allowed_widget_origins, return_hosts)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           on conflict (org_id) do update set slug=excluded.slug, display_name=excluded.display_name, primary_color=excluded.primary_color, logo_asset_path=excluded.logo_asset_path, hours=excluded.hours,
             directions=excluded.directions, public_contact=excluded.public_contact, services=excluded.services, allowed_widget_origins=excluded.allowed_widget_origins, return_hosts=excluded.return_hosts, updated_at=now()
           returning *`,
          [p.orgId, slug, String(input.displayName).trim(), input.primaryColor ?? "#4338CA", input.logoAssetPath ?? null, input.hours ?? null, input.directions ?? null, input.publicContact ?? null, JSON.stringify(input.services ?? []), input.allowedWidgetOrigins ?? [], input.returnHosts ?? []])).rows[0];
        await audit(c, p.orgId, p.userId, "PORTAL_PROFILE_SAVED", "passport_portal", p.orgId, { status: r.status });
        return staffView(r);
      } catch (e) {
        if (e instanceof DomainError && e.code === "DUPLICATE") throw new DomainError("DUPLICATE", "PORTAL_SLUG_TAKEN: slug unavailable"); // global unique slug: one owner per slug
        throw e;
      }
    });
  }

  async function setPortalStatus(p: Principal, status: "PUBLISHED" | "UNPUBLISHED") {
    requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => {
      await requireFeature(c, p.orgId, PASSPORT_PORTAL_FLAG);
      const cur = (await c.query("select * from passport_portal_profiles where org_id=$1 for update", [p.orgId])).rows[0]; if (!cur) throw new DomainError("NOT_FOUND", "no portal draft");
      if (status === "PUBLISHED" && (!cur.display_name || (cur.services as unknown[]).length === 0)) throw new DomainError("INVALID_INPUT", "PORTAL_NOT_READY: add a name and at least one public service before publishing");
      const r = (await c.query("update passport_portal_profiles set status=$2, published_at=case when $2='PUBLISHED' then $3::timestamptz else published_at end, updated_at=now() where org_id=$1 returning *", [p.orgId, status, d.now()])).rows[0];
      await audit(c, p.orgId, p.userId, status === "PUBLISHED" ? "PORTAL_PUBLISHED" : "PORTAL_UNPUBLISHED", "passport_portal", p.orgId);
      return staffView(r);
    });
  }

  /** Public read by slug. Null (the caller answers the one 404) for an unknown slug, a draft, an unpublished portal and a flag-OFF organisation alike. */
  async function publicPortal(slug: string): Promise<{ portal: PublicPortal; widgetOrigins: string[] } | null> {
    if (!SLUG_RE.test(slug) || slug.includes("--")) return null;
    const row = (await db.system((c) => c.query("select * from passport_portal_profiles where slug=$1", [slug]))).rows[0];
    if (!row) return null;
    if (!(await db.tenant(row.org_id, (c) => featureOn(c, row.org_id, PASSPORT_PORTAL_FLAG)))) return null;
    const pr = toRow(row), portal = publicProjection(pr);
    return portal ? { portal, widgetOrigins: pr.allowedWidgetOrigins } : null;
  }

  return { getPortal, upsertPortal, setPortalStatus, publicPortal };
}
