import { createHash, randomUUID } from "node:crypto";
import { providers } from "@kiorex/engines";
import { DomainError } from "@kiorly/vertical-framework";
import { claimEvent, invoiceTotal } from "@kiorly/dental-domain";
import type { Claim, ClaimEvent, Invoice } from "@kiorly/dental-domain";
import { ident, effectiveFlags, notFound, row } from "./core.ts";
import type { Deps, Op, Rec } from "./core.ts";

/**
 * Provider wiring on the shared provider layer (@kiorex/engines `providers`, hosted by @kiorly/provider-host). Everything is OFF until the clinic switches the launch-locked flag on and FIXTURE_TESTED only:
 * no real scanner or payer was contacted. The old paths (manual claim tracking, attachment upload) are unchanged with the flags off.
 *   E47 attachment malware scan, fail closed     dental.upload_scan
 *   E34 insurance eligibility and claim submit   dental.provider_insurance
 * Dental has no PACS or push wiring: imaging goes through the Radiology engine, and the staff app has no device registry.
 */
export const FAMILY_FLAG: Record<string, string> = { malware_scan: "dental.upload_scan", insurance: "dental.provider_insurance" };
export const FAMILIES = Object.keys(FAMILY_FLAG);
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const envOf = (): providers.Environment => { const e = process.env.KX_ENV; return e === "test" || e === "staging" || e === "prod" ? e : "dev"; };

export function providerApi(d: Deps, op: Op) {
  const { db } = d; const environment = d.providerEnvironment ?? envOf();
  const host = new providers.ProviderHost({
    tenantSql: (org, fn) => db.tenant(org, (c) => fn((t, p) => c.query(t, p as unknown[]))), environment,
    http: d.providerHttp ?? providers.makeFetchTransport(fetch),  ...(d.providerStream ? { stream: d.providerStream } : {}), env: d.providerSecrets ?? process.env, now: () => Date.parse(d.now()),
    resolveConfig: async (orgId, family): Promise<providers.ProviderConfig | null> => db.tenant(orgId, async (c) => {
      const flag = FAMILY_FLAG[family]; if (!flag || !effectiveFlags((await c.query("select key, enabled, gate_evidence from flag_state where org_id=$1", [orgId])).rows).has(flag)) return null;
      const r = (await c.query("select mode, adapter, settings from provider_settings where org_id=$1 and family=$2", [orgId, family])).rows[0];
      const mode = (r?.mode ?? "simulated") as providers.Mode;
      // production: a flag that is on without a sandbox or live adapter fails closed instead of silently running the engine fixture
      if (d.productionMode && mode === "simulated") throw new DomainError("PROVIDER_NOT_CONFIGURED", `${family}: production needs a sandbox or live adapter (the simulated fixture is refused)`);
      return { enabled: true, mode, adapter: (r?.adapter ?? "") as string, settings: (r?.settings ?? {}) as Record<string, string> };
    }),
  });
  const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
    try { return await fn(); } catch (e) {
      if (e instanceof providers.ProviderFlagOff) throw new DomainError("FEATURE_DISABLED", e.message);
      if (e instanceof providers.ProviderCallError) throw new DomainError("PROVIDER_ERROR", `the provider call failed (${e.code})`);
      if ((e as { code?: string })?.code === "PROVIDER_NOT_CONFIGURED") throw new DomainError("PROVIDER_NOT_CONFIGURED", (e as Error).message);
      throw e;
    }
  };

  const settings = op({ name: "set-provider-settings", perm: ["dental.admin"], write: true, admin: true, entity: "provider" }, async (x, i: Rec) => {
    const family = String(i.family ?? ""); const problems = providers.validateProviderDocument({ [family]: { mode: i.mode, adapter: i.adapter ?? "", settings: i.settings ?? {} } }, FAMILIES);
    if (d.productionMode && i.mode === "simulated") problems.push(`${family}.mode simulated is refused in production`);
    if (problems.length) throw new DomainError("BAD_REQUEST", problems.join("; "));
    await x.c.query("insert into provider_settings(org_id,family,mode,adapter,settings,updated_by) values($1,$2,$3,$4,$5,$6) on conflict (org_id,family) do update set mode=$3, adapter=$4, settings=$5, updated_by=$6, updated_at=now()", [x.orgId, family, i.mode, i.adapter ?? "", JSON.stringify(i.settings ?? {}), x.p.userId]);
    return { id: family, family, mode: i.mode, adapter: i.adapter ?? "" };
  });
  const settingsList = op({ name: "list-provider-settings", perm: ["dental.admin"] }, async (x) => {
    const flags = effectiveFlags((await x.c.query("select key, enabled, gate_evidence from flag_state where org_id=$1", [x.orgId])).rows);
    return { environment, families: await Promise.all(FAMILIES.map(async (f) => { const r = (await x.c.query("select mode, adapter, settings from provider_settings where org_id=$1 and family=$2", [x.orgId, f])).rows[0]; return { family: f, flag: FAMILY_FLAG[f], enabled: flags.has(FAMILY_FLAG[f]!), mode: r?.mode ?? "simulated", adapter: r?.adapter ?? "", settings: r?.settings ?? {} }; })), breakers: host.runtime.breakerStates() };
  });

  /** E47: called before attachment bytes are stored. OFF = nothing happens. ON = only a CLEAN verdict passes; INFECTED, UNKNOWN, ERROR and a provider failure all refuse (fail closed); in prod only a LIVE scan counts. */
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

  // ---------- E34 ----------
  const memberHash = (orgId: string, memberId: string) => sha(`${orgId}:${memberId}`);
  const coverageOf = async (x: { c: import("./db.ts").Tx; orgId: string }, patientRef: string, payerId: string) => {
    const cov = (await x.c.query("select * from coverage where org_id=$1 and patient_ref=$2 and payer_id=$3", [x.orgId, patientRef, payerId])).rows[0] as Rec | undefined;
    if (!cov) throw new DomainError("COVERAGE_REQUIRED", "record the patient's coverage with this payer first"); return cov;
  };
  const eligibility = op({ name: "provider-eligibility", perm: ["dental.billing.manage", "dental.front_desk"], write: true, entity: "coverage" }, async (x, i: Rec) => {
    const ref = ident(i.patientRef, "patientRef"); const payerId = ident(i.payerId, "payerId"); await row(x.c, "patients", x.orgId, ref); const cov = await coverageOf(x, ref, payerId);
    return wrap(async () => {
      const key = `elig:${x.orgId}:${ref}:${payerId}:${x.now.slice(0, 10)}`;
      const r = await host.call(providers.insurance.insuranceFamily, { orgId: x.orgId, actor: x.p.userId }, "checkEligibility", (port) => port.checkEligibility({ idempotencyKey: key, payerRef: payerId, memberId: String(cov.member_id), serviceDate: x.now.slice(0, 10) }), { idempotencyKey: key, readOnly: true });
      const id = randomUUID();
      await x.c.query("insert into insurance_requests(id,org_id,subject_id,kind,payer_ref,member_ref_hash,status,provenance,adapter_id,created_by) values($1,$2,$3,'ELIGIBILITY',$4,$5,$6,$7,$8,$9)", [id, x.orgId, `${ref}:${payerId}`, payerId, memberHash(x.orgId, String(cov.member_id)), r.value.eligible, r.provenance, r.adapterId, x.p.userId]);
      return { id, eligible: r.value.eligible, provenance: r.provenance, adapter: r.adapterId };
    });
  });
  const claimSubmit = op({ name: "provider-submit-claim", perm: ["dental.billing.manage"], write: true, entity: "claim" }, async (x, i: Rec) => {
    const id = ident(i.claimId, "claimId"); const r = await row(x.c, "claims", x.orgId, id, true); const claim = r.claim as Claim;
    if (claim.state.state !== "DRAFT") throw new DomainError("INVALID_TRANSITION", `only a draft claim is submitted to a payer (this one is ${claim.state.state})`);
    const inv = (await row(x.c, "invoices", x.orgId, claim.invoiceId)).invoice as Invoice;
    const lines = inv.lines.map((l) => ({ code: l.code, amountMinor: l.qty * l.unitMinor - l.discountMinor })).filter((l) => l.amountMinor > 0);
    const items = lines.reduce((s, l) => s + l.amountMinor, 0) === claim.claimedMinor ? lines : [{ code: "CLAIM", amountMinor: claim.claimedMinor }];
    void invoiceTotal;
    return wrap(async () => {
      const key = `claim:${x.orgId}:${id}`;
      const a = await host.call(providers.insurance.insuranceFamily, { orgId: x.orgId, actor: x.p.userId }, "submitClaim", (port) => port.submitClaim({ idempotencyKey: key, payerRef: claim.payerId, memberId: claim.memberId, claimRef: id, currency: "EGP", serviceDate: (inv.issuedAt ?? inv.createdAt).slice(0, 10), items }), { idempotencyKey: key });
      const real = a.provenance !== "SIMULATED"; let applied = false; let cur = claim;
      // a simulated payer is recorded but never moves the claim; only a sandbox or live adapter's payer answer does, and a claim is approved only when the payer said so
      if (real && a.value.status !== "ERROR") {
        const o = (e: string) => ({ key: `${id}:${e}:${x.key}`, actor: x.p.userId, at: x.now });
        cur = claimEvent(cur, "submit", o("submit"), { payerReference: a.value.payerClaimRef }); const st = a.value.status;
        if (st === "APPROVED") cur = (a.value.approvedMinor ?? claim.claimedMinor) < claim.claimedMinor ? claimEvent(cur, "approve_part", o("approve_part"), { approvedMinor: a.value.approvedMinor! }) : claimEvent(cur, "approve", o("approve"));
        else if (st === "PARTIAL") cur = claimEvent(cur, "approve_part" as ClaimEvent, o("approve_part"), { approvedMinor: a.value.approvedMinor ?? 1 });
        else if (st === "DENIED") cur = claimEvent(cur, "deny", o("deny"), { reason: "declined by the payer" });
        await x.c.query("update claims set claim=$3, state=$4, rv=rv+1 where org_id=$1 and id=$2", [x.orgId, id, JSON.stringify(cur), cur.state.state]); applied = true;
      }
      await x.c.query("insert into insurance_requests(id,org_id,subject_id,kind,payer_ref,member_ref_hash,status,payer_claim_ref,approved_minor,provenance,adapter_id,applied,created_by) values($1,$2,$3,'CLAIM',$4,$5,$6,$7,$8,$9,$10,$11,$12)", [randomUUID(), x.orgId, id, claim.payerId, memberHash(x.orgId, claim.memberId), a.value.status, a.value.payerClaimRef, a.value.approvedMinor ?? null, a.provenance, a.adapterId, applied, x.p.userId]);
      return { id, status: a.value.status, payerClaimRef: a.value.payerClaimRef, approvedMinor: a.value.approvedMinor ?? null, provenance: a.provenance, applied, claimState: cur.state.state };
    });
  });
  void notFound;
  return { host, scanUpload, providerSettings: settings, providerSettingsList: settingsList, providerEligibility: eligibility, providerClaimSubmit: claimSubmit };
}
