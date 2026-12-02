import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { DomainError } from "./errors.ts";
import { applyEvent, newTracked } from "./state-machine.ts";
import type { Tracked } from "./state-machine.ts";
import { referralMachine } from "./machines.ts";
import type { ReferralEvent, ReferralState } from "./machines.ts";

export type ReferralSource = "KIOREX_DIGITAL" | "KIORLY_CLINIC" | "INTERNAL_DEPARTMENT" | "EXTERNAL_PROVIDER_DIGITAL" | "INDEPENDENT_DOCTOR_DIGITAL" | "EXTERNAL_PAPER" | "SELF_BOOKING";
export type TrustLevel = "DIGITAL_ATTESTED" | "MANUALLY_CONFIRMED" | "UNVERIFIED_EXTERNAL" | "SELF_BOOKED";
export type Priority = "ROUTINE" | "URGENT" | "STAT";
export type CredentialStatus = "VERIFIED" | "UNVERIFIED" | "EXPIRED" | "REJECTED" | "SUSPENDED";

export interface ReferralItem { itemId: string; modality: string; procedureCode: string; bodyRegion: string; laterality?: "LEFT" | "RIGHT" | "BILATERAL"; fulfilledByExamIds: string[] }
export interface ReferralDocument {
  referralId: string;
  /** Increments on amendment; old versions stay readable but are SUPERSEDED. */
  version: number;
  /** Opaque patient identity key from the shared identity engine, never name or national id. */
  patientKey: string;
  referrer: { practitionerId: string; organizationId: string; credentialStatus: CredentialStatus } | null;
  source: ReferralSource;
  items: ReferralItem[];
  clinicalIndication: string;
  priority: Priority;
  createdAt: string;
  expiresAt: string;
}

/** Signing seam: HMAC today, a KMS-backed signer later behind the same interface (same split as the eRx and Lab attestation). */
export interface Attestor { readonly kind: string; sign(hashHex: string): string; verify(hashHex: string, attestation: string): boolean }

export class HmacAttestor implements Attestor {
  readonly kind = "HMAC-SHA256-PLATFORM-INTEGRITY";
  private readonly secret: string;
  /** Fails closed: no default secret, minimum length. A missing production secret must stop issuance, not silently accept forgeries. */
  constructor(secret: string | undefined) {
    if (!secret || secret.length < 32) throw new DomainError("ATTESTOR_SECRET_MISSING", "referral attestation secret must be at least 32 characters");
    this.secret = secret;
  }
  sign(hashHex: string): string { return createHmac("sha256", this.secret).update(hashHex).digest("hex"); }
  verify(hashHex: string, attestation: string): boolean { return safeEq(this.sign(hashHex), attestation); }
}

export function safeEq(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

/** Deterministic JSON: sorted keys, so the hash never depends on property order. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}
/** Fulfilment bookkeeping is not part of what the doctor signed. */
function signedView(d: ReferralDocument) { return { ...d, items: d.items.map(({ fulfilledByExamIds: _f, ...rest }) => rest) }; }
export const documentHash = (d: ReferralDocument): string => sha256(canonicalJson(signedView(d)));

export interface ReferralRecord {
  document: ReferralDocument;
  trust: TrustLevel;
  contentHash: string | null;
  attestation: string | null;
  attestorKind: string | null;
  /** Only the hash of the secure reference is stored. */
  referenceHash: string | null;
  status: Tracked<ReferralState>;
  claim: { organizationId: string; at: string } | null;
  manualConfirmation: { by: string; method: string; at: string } | null;
  audit: { at: string; actor: string; action: string; detail?: string }[];
  /** Hashes of references that no longer work (cancelled or amended). */
  revokedReferenceHashes: string[];
}

const DIGITAL_SOURCES: ReferralSource[] = ["KIOREX_DIGITAL", "KIORLY_CLINIC", "INTERNAL_DEPARTMENT", "EXTERNAL_PROVIDER_DIGITAL", "INDEPENDENT_DOCTOR_DIGITAL"];
const newReference = (): { code: string; hash: string } => { const code = randomBytes(16).toString("base64url"); return { code, hash: sha256(code) }; };

export interface IssueResult { record: ReferralRecord; /** Shown once (QR / short code). Never stored in clear. */ secureReference: string }

/** Issues a digital referral. The referrer must be credential-VERIFIED (fail-safe, same gate as eRx). */
export function issueReferral(doc: ReferralDocument, attestor: Attestor, actor: string, now: string): IssueResult {
  if (!DIGITAL_SOURCES.includes(doc.source)) throw new DomainError("NOT_A_DIGITAL_SOURCE", `${doc.source} cannot be issued as a digital referral`);
  if (!doc.referrer) throw new DomainError("REFERRER_REQUIRED", "digital referrals need the referring professional");
  if (doc.referrer.credentialStatus !== "VERIFIED") throw new DomainError("REFERRER_NOT_VERIFIED", `referrer credential is ${doc.referrer.credentialStatus}`);
  if (!doc.items.length) throw new DomainError("NO_ITEMS", "a referral needs at least one requested examination");
  if (Date.parse(doc.expiresAt) <= Date.parse(now)) throw new DomainError("ALREADY_EXPIRED", "expiry must be in the future");
  const hash = documentHash(doc); const ref = newReference();
  const tracked = applyEvent(referralMachine, newTracked(referralMachine, doc.referralId), "issue", { key: `issue:${doc.referralId}:${doc.version}`, actor, at: now }).entity;
  return {
    secureReference: ref.code,
    record: { document: doc, trust: "DIGITAL_ATTESTED", contentHash: hash, attestation: attestor.sign(hash), attestorKind: attestor.kind, referenceHash: ref.hash, status: tracked, claim: null, manualConfirmation: null, revokedReferenceHashes: [], audit: [{ at: now, actor, action: "ISSUED" }] },
  };
}

/** A paper or unverifiable external referral is stored, but is NEVER presented as verified. */
export function receiveExternalPaperReferral(doc: ReferralDocument, actor: string, now: string): ReferralRecord {
  if (doc.source !== "EXTERNAL_PAPER") throw new DomainError("NOT_PAPER", "use issueReferral for digital sources");
  const tracked = applyEvent(referralMachine, newTracked(referralMachine, doc.referralId), "receive_external", { key: `recv:${doc.referralId}`, actor, at: now }).entity;
  return { document: doc, trust: "UNVERIFIED_EXTERNAL", contentHash: null, attestation: null, attestorKind: null, referenceHash: null, status: tracked, claim: null, manualConfirmation: null, revokedReferenceHashes: [], audit: [{ at: now, actor, action: "RECEIVED_UNVERIFIED_EXTERNAL" }] };
}

/**
 * A referral another Kiorly product issued and the platform announced (contract RadiologyReferralIssued), accepted at the centre with the patient's consent token.
 * The centre holds an announcement, not the issuer's attestation, so the record is MANUALLY_CONFIRMED with the method recorded, never DIGITAL_ATTESTED.
 */
export function acceptAnnouncedReferral(doc: ReferralDocument, actor: string, method: string, now: string): ReferralRecord {
  if (doc.source !== "KIORLY_CLINIC" && doc.source !== "KIOREX_DIGITAL") throw new DomainError("NOT_ANNOUNCED", "only Clinic or Kiorex announcements are accepted this way");
  const confirmed = confirmExternalManually(receiveExternalPaperReferral({ ...doc, source: "EXTERNAL_PAPER" }, actor, now), actor, method, now);
  return { ...confirmed, document: { ...confirmed.document, source: doc.source }, audit: confirmed.audit.map((a) => (a.action === "RECEIVED_UNVERIFIED_EXTERNAL" ? { ...a, action: "RECEIVED_ANNOUNCEMENT" } : a)) };
}

/** Staff phoned the referrer or checked a stamp: recorded and labelled MANUALLY_CONFIRMED, never "verified". */
export function confirmExternalManually(r: ReferralRecord, by: string, method: string, now: string): ReferralRecord {
  if (r.trust !== "UNVERIFIED_EXTERNAL") throw new DomainError("NOT_EXTERNAL", "only unverified external referrals are confirmed manually");
  if (!method.trim()) throw new DomainError("METHOD_REQUIRED", "record how it was confirmed");
  const status = applyEvent(referralMachine, r.status, "confirm_manually", { key: `confirm:${r.document.referralId}`, actor: by, at: now }).entity;
  return { ...r, status, trust: "MANUALLY_CONFIRMED", manualConfirmation: { by, method, at: now }, audit: [...r.audit, { at: now, actor: by, action: "MANUALLY_CONFIRMED", detail: method }] };
}

export interface PublicVerifyResult { /** The only thing a caller holding just a QR learns. */ valid: boolean }
export type InternalVerifyReason = "OK" | "UNKNOWN_REFERENCE" | "REVOKED_REFERENCE" | "TAMPERED" | "BAD_ATTESTATION" | "CANCELLED" | "EXPIRED" | "SUPERSEDED" | "NOT_DIGITAL" | "TERMINAL";

/** Internal reason is for audit and throttling only; callers of a public endpoint must return only `valid`, identical for every failure. */
export function verifyReference(r: ReferralRecord | undefined, presented: string, attestor: Attestor, now: string): { public: PublicVerifyResult; internal: InternalVerifyReason } {
  const fail = (reason: InternalVerifyReason) => ({ public: { valid: false }, internal: reason });
  const h = sha256(presented ?? "");
  if (!r) return fail("UNKNOWN_REFERENCE");
  if (r.revokedReferenceHashes.some((x) => safeEq(x, h))) return fail("REVOKED_REFERENCE");
  if (!r.referenceHash || !safeEq(r.referenceHash, h)) return fail("UNKNOWN_REFERENCE");
  if (r.trust !== "DIGITAL_ATTESTED" || !r.contentHash || !r.attestation) return fail("NOT_DIGITAL");
  if (!safeEq(documentHash(r.document), r.contentHash)) return fail("TAMPERED");
  if (!attestor.verify(r.contentHash, r.attestation)) return fail("BAD_ATTESTATION");
  const s = r.status.state;
  if (s === "CANCELLED") return fail("CANCELLED");
  if (s === "SUPERSEDED") return fail("SUPERSEDED");
  if (s === "EXPIRED" || Date.parse(r.document.expiresAt) <= Date.parse(now)) return fail("EXPIRED");
  if (["FULFILLED", "REJECTED"].includes(s)) return fail("TERMINAL");
  return { public: { valid: true }, internal: "OK" };
}

export interface Disclosure { referralId: string; trust: TrustLevel; items: Pick<ReferralItem, "itemId" | "modality" | "procedureCode" | "bodyRegion" | "laterality">[]; clinicalIndication: string; priority: Priority; referrerOrganizationId: string | null; remainingItemIds: string[] }

/**
 * Controlled disclosure: only after a valid reference AND patient identity proof from the shared identity engine, and
 * bound to ONE radiology organisation (replay protection: a second organisation cannot claim the same referral).
 * A QR alone never returns clinical content.
 */
export function claimReferral(r: ReferralRecord, presented: string, attestor: Attestor, claimant: { organizationId: string; actor: string }, patientIdentityProven: boolean, now: string): { record: ReferralRecord; disclosure: Disclosure } {
  const v = verifyReference(r, presented, attestor, now);
  if (!v.public.valid) throw new DomainError("REFERRAL_NOT_VALID", "referral could not be verified");
  if (!patientIdentityProven) throw new DomainError("PATIENT_PROOF_REQUIRED", "patient identity must be confirmed before disclosure");
  if (r.claim && r.claim.organizationId !== claimant.organizationId) throw new DomainError("ALREADY_CLAIMED", "referral already claimed by another organisation");
  let status = r.status;
  if (status.state === "ISSUED") status = applyEvent(referralMachine, status, "verify", { key: `verify:${r.document.referralId}:${r.document.version}`, actor: claimant.actor, at: now }).entity;
  const rec: ReferralRecord = { ...r, status, claim: r.claim ?? { organizationId: claimant.organizationId, at: now }, audit: [...r.audit, { at: now, actor: claimant.actor, action: "CLAIMED", detail: claimant.organizationId }] };
  return { record: rec, disclosure: disclose(rec) };
}

export function disclose(r: ReferralRecord): Disclosure {
  return {
    referralId: r.document.referralId, trust: r.trust,
    items: r.document.items.map(({ itemId, modality, procedureCode, bodyRegion, laterality }) => ({ itemId, modality, procedureCode, bodyRegion, laterality })),
    clinicalIndication: r.document.clinicalIndication, priority: r.document.priority,
    referrerOrganizationId: r.document.referrer?.organizationId ?? null,
    remainingItemIds: r.document.items.filter((i) => i.fulfilledByExamIds.length === 0).map((i) => i.itemId),
  };
}

function revokeRef(r: ReferralRecord): string[] { return r.referenceHash ? [...r.revokedReferenceHashes, r.referenceHash] : r.revokedReferenceHashes; }

/** Only the referrer's organisation or the issuing doctor cancels; the reference stops working immediately. */
export function cancelReferral(r: ReferralRecord, actor: string, reason: string, now: string): ReferralRecord {
  if (!reason.trim()) throw new DomainError("REASON_REQUIRED", "cancellation needs a reason");
  const status = applyEvent(referralMachine, r.status, "cancel", { key: `cancel:${r.document.referralId}:${r.document.version}`, actor, at: now }).entity;
  return { ...r, status, revokedReferenceHashes: revokeRef(r), referenceHash: null, audit: [...r.audit, { at: now, actor, action: "CANCELLED", detail: reason }] };
}

/** Amendment: a NEW version with a NEW reference; the old record is SUPERSEDED and its reference revoked. History is kept. */
export function amendReferral(r: ReferralRecord, changes: Partial<Pick<ReferralDocument, "items" | "clinicalIndication" | "priority" | "expiresAt">>, attestor: Attestor, actor: string, reason: string, now: string): { superseded: ReferralRecord; next: IssueResult } {
  if (!reason.trim()) throw new DomainError("REASON_REQUIRED", "amendment needs a reason");
  if (r.trust !== "DIGITAL_ATTESTED") throw new DomainError("NOT_DIGITAL", "only digitally attested referrals are amended");
  if (["PARTIALLY_FULFILLED", "FULFILLED"].includes(r.status.state)) throw new DomainError("ALREADY_FULFILLING", "a referral being fulfilled is cancelled or completed, not amended");
  const status = applyEvent(referralMachine, r.status, "supersede", { key: `supersede:${r.document.referralId}:${r.document.version}`, actor, at: now }).entity;
  const superseded: ReferralRecord = { ...r, status, revokedReferenceHashes: revokeRef(r), referenceHash: null, audit: [...r.audit, { at: now, actor, action: "SUPERSEDED", detail: reason }] };
  const doc: ReferralDocument = { ...r.document, ...changes, version: r.document.version + 1, items: (changes.items ?? r.document.items).map((i) => ({ ...i })) };
  return { superseded, next: issueReferral(doc, attestor, actor, now) };
}

/** Partial fulfilment of multi-examination referrals. Idempotent per (item, exam). */
export function recordFulfilment(r: ReferralRecord, itemId: string, examId: string, actor: string, now: string): ReferralRecord {
  if (!["VERIFIED", "MANUALLY_CONFIRMED", "PARTIALLY_FULFILLED"].includes(r.status.state)) throw new DomainError("NOT_FULFILLABLE", `referral is ${r.status.state}`);
  const item = r.document.items.find((i) => i.itemId === itemId);
  if (!item) throw new DomainError("UNKNOWN_ITEM", `no item ${itemId}`);
  if (item.fulfilledByExamIds.includes(examId)) return r;
  if (item.fulfilledByExamIds.length > 0) throw new DomainError("ITEM_ALREADY_FULFILLED", `item ${itemId} already fulfilled by another examination`);
  const items = r.document.items.map((i) => (i.itemId === itemId ? { ...i, fulfilledByExamIds: [...i.fulfilledByExamIds, examId] } : i));
  const done = items.every((i) => i.fulfilledByExamIds.length > 0);
  const event: ReferralEvent = done ? "fulfil_all" : "fulfil_part";
  const status = applyEvent(referralMachine, r.status, event, { key: `fulfil:${r.document.referralId}:${itemId}:${examId}`, actor, at: now }).entity;
  return { ...r, document: { ...r.document, items }, status, audit: [...r.audit, { at: now, actor, action: "FULFILLED_ITEM", detail: `${itemId}:${examId}` }] };
}

/** Time-based expiry sweep for a record. */
export function expireIfDue(r: ReferralRecord, now: string): ReferralRecord {
  if (Date.parse(r.document.expiresAt) > Date.parse(now) || referralMachine.terminal.includes(r.status.state)) return r;
  const status = applyEvent(referralMachine, r.status, "expire", { key: `expire:${r.document.referralId}`, actor: "system", at: now }).entity;
  return { ...r, status, revokedReferenceHashes: revokeRef(r), referenceHash: null, audit: [...r.audit, { at: now, actor: "system", action: "EXPIRED" }] };
}
