import { KIORLY_HEADERS, REFERENCE_FEED_DEFAULT_PAGE, REFERENCE_FEED_PATH, normaliseSearchText, signControlPlaneRequest, signKiorlyRequest, validateReferenceFeedPage, verifyReferenceFeedPage } from "@kiorly/contracts";
import type { ReferenceFeedItem, ReferenceFeedPage, ReferenceRadiologyProcedurePayload } from "@kiorly/contracts";
import { DomainError } from "@kiorly/radiology-domain";
import { requirePermission, requireRole } from "./auth.ts";
import type { Principal } from "./auth.ts";
import type { Db } from "./db.ts";
import { withKiorlyEnv } from "./env-alias.ts";

/**
 * E20 feed: the LOINC/RSNA Radiology Playbook from the Kiorly reference catalogue (contracts 1.70.0 RAD_LOINC_PLAYBOOK), the same signed snapshot feed
 * Kiorly Lab and Pharmacy use. Every page is schema-checked and its signature verified with this product's secret (never sent); the whole snapshot is
 * applied in ONE transaction, so a failure keeps the previous version. The platform scopes kiorly-radiology to this kind only.
 */
export const PLAYBOOK_KIND = "RAD_LOINC_PLAYBOOK" as const;
export const LOINC = "http://loinc.org";
const MAX_PAGES = 400, MAX_ITEMS = 300_000, MIN_MANUAL_GAP_MS = 60_000;

export interface FeedConn { baseUrl: string; key: string; secret: string; scheme: "product-key" | "client" }
/**
 * The control-plane product key (KIORLY_PRODUCT_KEY / KIORLY_PRODUCT_SECRET) or else the dedicated feed credential (KIORLY_REFERENCE_FEED_CLIENT_KEY /
 * _SECRET, secret at least 32 characters); origin KIORLY_REFERENCE_FEED_URL, else that of KIORLY_FLAGS_URL. Nothing configured = null.
 */
export function feedConn(raw: Record<string, string | undefined>): FeedConn | null {
  const env = withKiorlyEnv(raw);
  const pk = env.KIORLY_PRODUCT_KEY?.trim(), ps = env.KIORLY_PRODUCT_SECRET?.trim();
  const sk = env.KIORLY_REFERENCE_FEED_CLIENT_KEY?.trim(), ss = env.KIORLY_REFERENCE_FEED_CLIENT_SECRET?.trim();
  const cred = pk && ps ? { key: pk, secret: ps, scheme: "product-key" as const } : sk && ss && sk.length >= 8 && ss.length >= 32 ? { key: sk, secret: ss, scheme: "client" as const } : null;
  if (!cred) return null;
  let baseUrl = env.KIORLY_REFERENCE_FEED_URL?.trim();
  if (!baseUrl) { const f = env.KIORLY_FLAGS_URL?.trim(); if (!f) return null; try { baseUrl = `${new URL(f).origin}${REFERENCE_FEED_PATH}`; } catch { return null; } }
  return { baseUrl: baseUrl.replace(/\/$/, ""), ...cred };
}
function feedHeaders(conn: FeedConn, path: string): Record<string, string> {
  if (conn.scheme === "product-key") return signControlPlaneRequest({ productKey: conn.key, productSecret: conn.secret, method: "GET", path }).headers;
  const h: Record<string, string> = { ...signKiorlyRequest({ clientKey: conn.key, clientSecret: conn.secret, method: "GET", path }).headers };
  delete h[KIORLY_HEADERS.clientSecret];
  return h;
}

export async function fetchSnapshot(conn: FeedConn, since: number, fetchImpl: typeof fetch): Promise<{ catalogue: ReferenceFeedPage["catalogue"]; snapshotSeq: number; items: ReferenceFeedItem[] }> {
  const items: ReferenceFeedItem[] = []; let after: string | undefined; let first: ReferenceFeedPage | null = null;
  for (let n = 0; n < MAX_PAGES; n++) {
    const url = new URL(`${conn.baseUrl}/${PLAYBOOK_KIND}/snapshot`);
    url.searchParams.set("since", String(since)); url.searchParams.set("limit", String(REFERENCE_FEED_DEFAULT_PAGE)); if (after) url.searchParams.set("after", after);
    const res = await fetchImpl(url, { headers: feedHeaders(conn, url.pathname), signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`feed HTTP ${res.status}`);
    const page = (await res.json()) as ReferenceFeedPage;
    const problems = validateReferenceFeedPage(page); if (problems.length) throw new Error(`feed page rejected: ${problems[0]}`);
    if (!verifyReferenceFeedPage(conn.secret, page)) throw new Error("feed page signature invalid");
    if (page.kind !== PLAYBOOK_KIND || page.since !== since) throw new Error("feed page does not answer the request");
    first ??= page; items.push(...page.items);
    if (items.length > MAX_ITEMS) throw new Error("feed is larger than this product accepts");
    if (!page.nextAfter) return { catalogue: first.catalogue, snapshotSeq: first.snapshotSeq, items };
    after = page.nextAfter;
  }
  throw new Error("feed has too many pages");
}

const s = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
export type SyncResult = { status: "updated" | "unchanged" | "failed" | "not-configured" | "throttled"; snapshotSeq: number; fetched: number; error?: string };

export function referenceApi(d: { db: Db; referenceFeed?: FeedConn | null; referenceFetch?: typeof fetch }) {
  const { db } = d; let running = false;
  const NAME = "Imaging procedures (LOINC/RSNA Radiology Playbook)";
  const state = async () => (await db.system((c) => c.query("select * from reference_catalogue_state where kind=$1", [PLAYBOOK_KIND]))).rows[0];

  async function syncOnce(trigger: "schedule" | "manual"): Promise<SyncResult> {
    const conn = d.referenceFeed ?? null; const st = await state(); const seq = Number(st?.snapshot_seq ?? 0);
    if (!conn) return { status: "not-configured", snapshotSeq: seq, fetched: 0 };
    if (running || (trigger === "manual" && st?.last_attempt_at && Date.now() - new Date(st.last_attempt_at).getTime() < MIN_MANUAL_GAP_MS)) return { status: "throttled", snapshotSeq: seq, fetched: 0 };
    running = true;
    const mark = (status: string | null, err: string | null) => db.system((c) => c.query(`insert into reference_catalogue_state(kind, name, last_attempt_at, last_status, last_error) values($1,$2,now(),$3,$4)
      on conflict (kind) do update set last_attempt_at=now(), last_status=coalesce($3, reference_catalogue_state.last_status), last_error=$4`, [PLAYBOOK_KIND, NAME, status, err]));
    try {
      await mark(null, null);
      const f = d.referenceFetch ?? fetch;
      let snap = await fetchSnapshot(conn, seq, f);
      if (snap.snapshotSeq < seq) snap = await fetchSnapshot(conn, 0, f); // the platform holds an older sequence (restored database): take the full list again
      await db.system(async (c) => {
        for (const i of snap.items) {
          const x = i.payload as ReferenceRadiologyProcedurePayload;
          const search = normaliseSearchText([i.code, i.nameEn, i.nameAr, x.rpid, x.modality, x.anatomicRegion, x.anatomicFocus].filter(Boolean).join(" "));
          await c.query(`insert into reference_rad_procedures(item_key, version, status, loinc_num, name_en, name_ar, rpid, modality, anatomic_region, anatomic_focus, laterality, search_text, payload, snapshot_seq, source_name, source_as_of, licence_code, synced_at)
            values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,now())
            on conflict (item_key) do update set version=excluded.version, status=excluded.status, loinc_num=excluded.loinc_num, name_en=excluded.name_en, name_ar=excluded.name_ar, rpid=excluded.rpid,
              modality=excluded.modality, anatomic_region=excluded.anatomic_region, anatomic_focus=excluded.anatomic_focus, laterality=excluded.laterality, search_text=excluded.search_text, payload=excluded.payload,
              snapshot_seq=excluded.snapshot_seq, source_name=excluded.source_name, source_as_of=excluded.source_as_of, licence_code=excluded.licence_code, synced_at=now()
            where excluded.version >= reference_rad_procedures.version`,
            [i.itemKey, i.version, i.status, i.code, i.nameEn, i.nameAr, s(x.rpid), s(x.modality), s(x.anatomicRegion), s(x.anatomicFocus), s(x.laterality), search, JSON.stringify(i.payload), i.snapshotSeq, i.source.name, i.source.asOf.slice(0, 10), i.source.licenceCode]);
        }
        const n = Number((await c.query("select count(*)::int n from reference_rad_procedures where status='ACTIVE'")).rows[0].n); const k = snap.catalogue;
        await c.query(`insert into reference_catalogue_state(kind, name, name_ar, licence_code, attribution_text, export_allowed, snapshot_seq, as_of, source_name, source_version, item_count, last_sync_at, last_attempt_at, last_status, last_error)
          values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now(),now(),'OK',null)
          on conflict (kind) do update set name=excluded.name, name_ar=excluded.name_ar, licence_code=excluded.licence_code, attribution_text=excluded.attribution_text, export_allowed=excluded.export_allowed,
            snapshot_seq=excluded.snapshot_seq, as_of=excluded.as_of, source_name=excluded.source_name, source_version=excluded.source_version, item_count=excluded.item_count, last_sync_at=now(), last_status='OK', last_error=null`,
          [PLAYBOOK_KIND, k.name, k.nameAr, k.licenceCode, k.attributionText, k.exportAllowed, snap.snapshotSeq, k.asOf, k.sourceName, k.sourceVersion, n]);
      });
      return { status: snap.items.length ? "updated" : "unchanged", snapshotSeq: snap.snapshotSeq, fetched: snap.items.length };
    } catch (e) {
      const msg = String((e as Error).message ?? e).slice(0, 300);
      console.error(JSON.stringify({ name: "reference_sync_failed", kind: PLAYBOOK_KIND, error: msg }));
      await mark("FAILED", msg).catch(() => undefined);
      return { status: "failed", snapshotSeq: seq, fetched: 0, error: msg };
    } finally { running = false; }
  }

  /** What staff see: the list's source, attribution and size; BEING_LICENSED while the platform has published nothing (no data is ever invented). */
  async function playbookStatus(p: Principal) {
    requirePermission(p, "radiology.view");
    const st = await state(); const count = Number(st?.item_count ?? 0);
    return { kind: PLAYBOOK_KIND, configured: !!d.referenceFeed, status: count > 0 ? "AVAILABLE" : "BEING_LICENSED", itemCount: count, snapshotSeq: Number(st?.snapshot_seq ?? 0),
      name: st?.name ?? NAME, nameAr: st?.name_ar ?? null, attributionText: st?.attribution_text ?? "", licenceCode: st?.licence_code ?? null, sourceVersion: st?.source_version ?? null,
      lastSyncAt: st?.last_sync_at ?? null, lastStatus: st?.last_status ?? null };
  }
  async function playbookSync(p: Principal) { requireRole(p, "KIORLY_ADMIN"); const r = await syncOnce("manual"); if (r.status === "not-configured") throw new DomainError("NOT_CONFIGURED", "the reference feed is not configured"); return r; }
  return { playbookStatus, playbookSync, referenceSyncTick: () => syncOnce("schedule") };
}
