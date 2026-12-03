import { createHash, randomUUID } from "node:crypto";
import { providers } from "@kiorex/engines";
import { DomainError, paymentMachine } from "@kiorly/radiology-domain";
import { requirePermission } from "./auth.ts";
import type { Principal } from "./auth.ts";
import { audit, transitionRow } from "./db.ts";
import type { Db, Tx } from "./db.ts";
import { flagOn } from "./pacs-integration.ts";
import type { Deps } from "./deps.ts";

/**
 * Provider wiring on the shared provider layer (@kiorex/engines `providers`, hosted by @kiorly/provider-host). Everything here is OFF until the organisation switches the launch-locked flag on
 * and FIXTURE_TESTED only: no real PACS, scanner, payer or push service was contacted. The old paths (the tenant DICOMweb adapter, manual upload, the notification port) are unchanged with the flags off.
 *   E45 PACS study query and viewer link   radiology.provider_pacs
 *   E47 upload malware scan (fail closed)  radiology.upload_scan
 *   E34 insurance eligibility and claim    radiology.provider_insurance
 *   E38 push to staff devices              radiology.provider_push
 */
export const FAMILY_FLAG: Record<string, string> = { pacs: "radiology.provider_pacs", malware_scan: "radiology.upload_scan", insurance: "radiology.provider_insurance", push: "radiology.provider_push" };
export const FAMILIES = Object.keys(FAMILY_FLAG);
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const envOf = (): providers.Environment => { const e = process.env.KX_ENV; return e === "test" || e === "staging" || e === "prod" ? e : "dev"; };

export function providerWiring(d: Deps) {
  const { db } = d; const environment = d.providerEnvironment ?? envOf();
  const host = new providers.ProviderHost({
    tenantSql: (org, fn) => db.tenant(org, (c) => fn((t, p) => c.query(t, p as unknown[]))), environment,
    http: d.providerHttp ?? providers.makeFetchTransport(fetch),  ...(d.providerStream ? { stream: d.providerStream } : {}), env: d.providerSecrets ?? process.env, ...(d.now ? { now: () => Date.parse(d.now()) } : {}),
    resolveConfig: async (orgId, family): Promise<providers.ProviderConfig | null> => db.tenant(orgId, async (c) => {
      const flag = FAMILY_FLAG[family]; if (!flag || !(await flagOn(c, orgId, flag))) return null;
      const r = (await c.query("select mode, adapter, settings from provider_settings where org_id=$1 and family=$2", [orgId, family])).rows[0];
      const mode = (r?.mode ?? "simulated") as providers.Mode;
      // production (parity with Dental): a flag that is on without a sandbox or live adapter fails closed instead of silently running the engine fixture
      if (d.productionMode && mode === "simulated") throw new DomainError("PROVIDER_NOT_CONFIGURED", `${family}: production needs a sandbox or live adapter (the simulated fixture is refused)`);
      return { enabled: true, mode, adapter: (r?.adapter ?? "") as string, settings: (r?.settings ?? {}) as Record<string, string> };
    }),
  });
  const ctxOf = (p: Principal) => ({ orgId: p.orgId, actor: p.userId });
  /** A provider failure is reported as a domain error with a stable code; a family that is OFF is FEATURE_DISABLED. Nothing is ever simulated into success. */
  const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
    try { return await fn(); } catch (e) {
      if (e instanceof providers.ProviderFlagOff) throw new DomainError("FEATURE_DISABLED", e.message);
      if (e instanceof providers.ProviderCallError) throw new DomainError("PROVIDER_ERROR", `the provider call failed (${e.code})`);
      if ((e as { code?: string })?.code === "PROVIDER_NOT_CONFIGURED") throw new DomainError("PROVIDER_NOT_CONFIGURED", (e as Error).message);
      throw e;
    }
  };

  // ---------- settings ----------
  async function setProviderSettings(p: Principal, family: string, i: { mode?: unknown; adapter?: unknown; settings?: unknown }) {
    requirePermission(p, "radiology.admin");
    const doc = { [family]: { mode: i.mode, adapter: i.adapter ?? "", settings: i.settings ?? {} } }; const problems = providers.validateProviderDocument(doc, FAMILIES);
    if (d.productionMode && i.mode === "simulated") problems.push(`${family}.mode simulated is refused in production`);
    if (problems.length) throw new DomainError("INVALID_INPUT", problems.join("; "));
    return db.tenant(p.orgId, async (c) => {
      await c.query("insert into provider_settings(org_id,family,mode,adapter,settings,updated_by) values($1,$2,$3,$4,$5,$6) on conflict (org_id,family) do update set mode=$3, adapter=$4, settings=$5, updated_by=$6, updated_at=now()", [p.orgId, family, i.mode, i.adapter ?? "", JSON.stringify(i.settings ?? {}), p.userId]);
      await audit(c, p.orgId, p.userId, "PROVIDER_SETTINGS_CHANGED", "provider", family, { mode: String(i.mode), adapter: String(i.adapter ?? "") });
      return { family, mode: i.mode, adapter: i.adapter ?? "" };
    });
  }
  async function listProviderSettings(p: Principal) {
    requirePermission(p, "radiology.admin");
    return db.tenant(p.orgId, async (c) => ({ environment, families: await Promise.all(FAMILIES.map(async (f) => { const r = (await c.query("select mode, adapter, settings from provider_settings where org_id=$1 and family=$2", [p.orgId, f])).rows[0]; return { family: f, flag: FAMILY_FLAG[f], enabled: await flagOn(c, p.orgId, FAMILY_FLAG[f]!), mode: r?.mode ?? "simulated", adapter: r?.adapter ?? "", settings: r?.settings ?? {} }; })), breakers: host.runtime.breakerStates() }));
  }

  // ---------- E45: PACS study query and viewer link ----------
  async function providerPacsStudies(p: Principal, examId: string) {
    requirePermission(p, "radiology.images.view");
    const ex = await db.tenant(p.orgId, async (c) => (await c.query("select accession from exams where id=$1", [examId])).rows[0] as { accession: string } | undefined);
    if (!ex) throw new DomainError("NOT_FOUND", "exam");
    return wrap(async () => {
      const r = await host.call(providers.pacs.pacsFamily, ctxOf(p), "searchStudies", (port) => port.searchStudies({ accessionNumber: ex.accession, limit: 10 }));
      const first = r.value.studies[0];
      const link = first ? await host.call(providers.pacs.pacsFamily, ctxOf(p), "studyViewerUrl", (port) => port.studyViewerUrl({ studyInstanceUid: first.studyInstanceUid })).then((x) => x.value.url, () => null) : null;
      return { provenance: r.provenance, adapter: r.adapterId, studies: r.value.studies, viewerUrl: link, note: r.provenance === "SIMULATED" ? "simulated answer: not from a PACS" : undefined };
    });
  }

  // ---------- E47: upload scanning, fail closed ----------
  /** Called before any uploaded bytes are stored. Flag OFF: nothing happens. Flag ON: only a CLEAN verdict passes; INFECTED, UNKNOWN, ERROR and a provider failure all refuse the upload, and in prod only a LIVE scan counts. */
  async function scanUpload(orgId: string, subjectId: string, filename: string, bytes: Uint8Array): Promise<{ scanned: boolean }> {
    if (!(await host.enabled("malware_scan", orgId))) return { scanned: false };
    const buf = Buffer.from(bytes); const digest = sha(buf); let verdict: providers.malware.ScanVerdict = "ERROR"; let provenance: string | null = null; let adapter: string | null = null; let reason: string | null = null;
    try {
      const r = await host.call(providers.malware.malwareFamily, { orgId, actor: "upload" }, "scan", (port) => port.scan({ filename: filename.slice(0, 120), sizeBytes: buf.length, sha256: digest, bytes: buf }), { idempotencyKey: `scan:${digest}`, readOnly: true });
      verdict = r.value.verdict; provenance = r.provenance; adapter = r.adapterId;
      if (environment === "prod" && r.provenance !== "LIVE") { verdict = "ERROR"; reason = "a real scanner is required in production"; }
    } catch (e) { reason = e instanceof providers.ProviderCallError ? e.code : (e as { code?: string }).code ?? "ERROR"; }
    const accepted = verdict === "CLEAN" && providers.malware.isSafeToStore({ verdict });
    await db.tenant(orgId, (c) => c.query("insert into upload_scans(org_id,subject_id,sha256,size_bytes,verdict,provenance,adapter_id,accepted,reason) values($1,$2,$3,$4,$5,$6,$7,$8,$9)", [orgId, subjectId, digest, buf.length, verdict, provenance, adapter, accepted, reason]));
    if (!accepted) throw new DomainError(verdict === "INFECTED" ? "UPLOAD_QUARANTINED" : "UPLOAD_NOT_VERIFIED_CLEAN", verdict === "INFECTED" ? "the file was refused: malware detected" : "the file was refused: it could not be verified as clean");
    return { scanned: true };
  }

  // ---------- E34: insurance eligibility and claim for a booking ----------
  const memberHash = (orgId: string, memberId: string) => sha(`${orgId}:${memberId}`);
  const payerOk = (v: unknown) => typeof v === "string" && /^[A-Za-z0-9_.:-]{1,60}$/.test(v);
  const memberOk = (v: unknown) => typeof v === "string" && /^[A-Za-z0-9_.:/-]{3,60}$/.test(v);
  async function insuranceEligibility(p: Principal, bookingId: string, i: { payerRef?: unknown; memberId?: unknown }) {
    requirePermission(p, "radiology.register");
    if (!payerOk(i.payerRef) || !memberOk(i.memberId)) throw new DomainError("INVALID_INPUT", "payerRef and memberId are required");
    const b = await db.tenant(p.orgId, async (c) => (await c.query("select starts_at from bookings where id=$1", [bookingId])).rows[0] as { starts_at: Date } | undefined); if (!b) throw new DomainError("NOT_FOUND", "booking");
    const key = `elig:${bookingId}:${sha(String(i.payerRef) + String(i.memberId)).slice(0, 12)}`;
    return wrap(async () => {
      const r = await host.call(providers.insurance.insuranceFamily, ctxOf(p), "checkEligibility", (port) => port.checkEligibility({ idempotencyKey: key, payerRef: String(i.payerRef), memberId: String(i.memberId), serviceDate: b.starts_at.toISOString().slice(0, 10) }), { idempotencyKey: key, readOnly: true });
      const id = randomUUID();
      await db.tenant(p.orgId, async (c) => { await c.query("insert into insurance_requests(id,org_id,subject_id,kind,payer_ref,member_ref_hash,status,provenance,adapter_id,created_by) values($1,$2,$3,'ELIGIBILITY',$4,$5,$6,$7,$8,$9)", [id, p.orgId, bookingId, i.payerRef, memberHash(p.orgId, String(i.memberId)), r.value.eligible, r.provenance, r.adapterId, p.userId]); await audit(c, p.orgId, p.userId, "INSURANCE_ELIGIBILITY_CHECKED", "booking", bookingId, { eligible: r.value.eligible, provenance: r.provenance }); });
      return { requestId: id, eligible: r.value.eligible, provenance: r.provenance, adapter: r.adapterId };
    });
  }
  async function insuranceClaim(p: Principal, bookingId: string, i: { payerRef?: unknown; memberId?: unknown }) {
    requirePermission(p, "radiology.finance.view");
    if (!payerOk(i.payerRef) || !memberOk(i.memberId)) throw new DomainError("INVALID_INPUT", "payerRef and memberId are required");
    const ctx = await db.tenant(p.orgId, async (c) => ({ b: (await c.query("select starts_at from bookings where id=$1", [bookingId])).rows[0] as { starts_at: Date } | undefined, items: (await c.query("select id, code, amount_minor from charge_items where booking_id=$1 and status in ('CAPTURED','INVOICED') order by created_at", [bookingId])).rows as { code: string; amount_minor: string }[] }));
    if (!ctx.b) throw new DomainError("NOT_FOUND", "booking"); if (!ctx.items.length) throw new DomainError("NO_CHARGES", "nothing to claim for this booking");
    const claimRef = `rad-${bookingId}`; const key = `claim:${bookingId}`;
    return wrap(async () => {
      const r = await host.call(providers.insurance.insuranceFamily, ctxOf(p), "submitClaim", (port) => port.submitClaim({ idempotencyKey: key, payerRef: String(i.payerRef), memberId: String(i.memberId), claimRef, currency: "EGP", serviceDate: ctx.b!.starts_at.toISOString().slice(0, 10), items: ctx.items.map((x) => ({ code: x.code, amountMinor: Number(x.amount_minor) })) }), { idempotencyKey: key });
      const real = r.provenance !== "SIMULATED"; const id = randomUUID(); let applied = false;
      await db.tenant(p.orgId, async (c) => {
        // a simulated answer is recorded but never moves the payment: only a sandbox or live adapter's payer answer may drive the state machine
        if (real) {
          const ev = r.value.status === "APPROVED" ? "insurance_approve" : r.value.status === "DENIED" ? "insurance_reject" : r.value.status === "QUEUED" ? "submit_insurance" : null;
          const pay = (await c.query("select id from payments where booking_id=$1", [bookingId])).rows[0];
          if (ev && pay) { try { await c.query("savepoint s"); await transitionRow(c, "payments", paymentMachine, pay.id as string, ev as never, { key: `ins:${id}`, actor: p.userId, at: d.now() }); await c.query("release savepoint s"); applied = true; } catch { await c.query("rollback to savepoint s"); } }
        }
        await c.query("insert into insurance_requests(id,org_id,subject_id,kind,payer_ref,member_ref_hash,status,payer_claim_ref,approved_minor,provenance,adapter_id,applied,created_by) values($1,$2,$3,'CLAIM',$4,$5,$6,$7,$8,$9,$10,$11,$12)", [id, p.orgId, bookingId, i.payerRef, memberHash(p.orgId, String(i.memberId)), r.value.status, r.value.payerClaimRef, r.value.approvedMinor ?? null, r.provenance, r.adapterId, applied, p.userId]);
        await audit(c, p.orgId, p.userId, "INSURANCE_CLAIM_SUBMITTED", "booking", bookingId, { status: r.value.status, provenance: r.provenance, applied });
      });
      return { requestId: id, status: r.value.status, payerClaimRef: r.value.payerClaimRef, approvedMinor: r.value.approvedMinor ?? null, provenance: r.provenance, applied };
    });
  }

  // ---------- E38: push to staff devices ----------
  async function registerPushDevice(p: Principal, i: { platform?: unknown; token?: unknown }) {
    requirePermission(p, "radiology.view");
    if (!["fcm", "expo", "apns"].includes(i.platform as string) || typeof i.token !== "string" || i.token.length < 8 || i.token.length > 4096) throw new DomainError("INVALID_INPUT", "platform (fcm, expo, apns) and token are required");
    return db.tenant(p.orgId, async (c) => {
      const id = randomUUID(); await c.query("insert into push_devices(id,org_id,user_id,platform,token) values($1,$2,$3,$4,$5) on conflict (org_id, token) do update set user_id=$3, platform=$4, revoked_at=null", [id, p.orgId, p.userId, i.platform, i.token]);
      await audit(c, p.orgId, p.userId, "PUSH_DEVICE_REGISTERED", "user", p.userId, { platform: String(i.platform) }); return { registered: true };
    });
  }
  /** Best effort, never blocks and never replaces the existing notification channels. Returns true only when a sandbox or live push was accepted (a simulated one is not a delivery). */
  async function pushToUser(orgId: string, userId: string, data: Record<string, string>): Promise<boolean> {
    try {
      const cfg = await host.config("push", orgId); if (!cfg) return false;
      const devices = await db.tenant(orgId, async (c) => (await c.query("select id, platform, token from push_devices where user_id=$1 and revoked_at is null", [userId])).rows as { id: string; platform: string; token: string }[]);
      let delivered = false;
      for (const dev of devices) {
        if (cfg.mode !== "simulated" && dev.platform !== cfg.adapter) continue; // a device is pushed only through its own platform's adapter
        try {
        const key = `push:${data.findingId ?? randomUUID()}:${dev.id}`;
        const r = await host.call(providers.push.pushFamily, { orgId, actor: "system" }, "send", (port) => port.send({ idempotencyKey: key, token: dev.token, title: "Kiorly", body: "A result needs your attention. Open the app.", data }), { idempotencyKey: key });
        if (r.value.invalidToken) await db.tenant(orgId, (c) => c.query("update push_devices set revoked_at=now() where id=$1", [dev.id]));
        else if (r.value.accepted && r.provenance !== "SIMULATED") delivered = true;
        } catch { /* one bad device never stops the others */ }
      }
      return delivered;
    } catch { return false; }
  }
  return { host, setProviderSettings, listProviderSettings, providerPacsStudies, scanUpload, insuranceEligibility, insuranceClaim, registerPushDevice, pushToUser };
}
export type ProviderWiring = ReturnType<typeof providerWiring>;
void (null as unknown as Tx); void (null as unknown as Db);
