import { randomUUID } from "node:crypto";
import { emitOutboxEvent } from "@kiorly/vertical-framework";
import type { Tx } from "./db.ts";
import { flagOn } from "./pacs-integration.ts";
import { RADIOLOGY_AGGREGATES, contractPort } from "./wire.ts";
import { rowToCredential } from "./credentials.ts";

/**
 * OB-29 credential events (S12 register -> Kiorly), the same contract as the Clinic's OB-24: ProviderCredentialStatusChanged (contracts 1.72.0+).
 * Behind radiology.credential_events, launch-locked and OFF (founder gate, as clinic.credential_events in contracts 1.74.0): OFF queues nothing.
 * ON queues one contract-checked event in the SAME transaction as the change, through the outbox. The payload has opaque ids, the credential
 * kind, the status, the validity date and the source only: no name, no licence number, no issuer, no document (ADR-029: nothing licence-bearing
 * reaches a Passport token; this is an event to Kiorly ops, not a claim). Statuses: VERIFIED (four-eyes verification), REVOKED, EXPIRING (once
 * per credential and expiry date, when the first expiry alert is raised), EXPIRED. SUSPENDED has no contract status and sends nothing.
 * Delivery needs the Kiorly receiver to accept the type from the radiology source (kiorly-marketplace RADIOLOGY_SOURCE_EVENTS) before the founder
 * switches the flag on.
 */
export const FLAG_CREDENTIAL_EVENTS = "radiology.credential_events";
export const CREDENTIAL_EVENT = "ProviderCredentialStatusChanged";
const KIND: Record<string, string> = { PROFESSIONAL_LICENCE: "PROFESSIONAL_LICENCE", SYNDICATE_REGISTRATION: "SYNDICATE_REGISTRATION", SPECIALTY_CERTIFICATE: "SPECIALTY_CERTIFICATE", RADIATION_SAFETY: "RADIATION_SAFETY" };
export type CredentialEventStatus = "VERIFIED" | "EXPIRING" | "EXPIRED" | "REVOKED";

export async function credentialEvent(c: Tx, orgId: string, row: { id: string; staff_ref: string; kind: string; expires_on?: unknown }, status: CredentialEventStatus, ctx: { at: string; actorRef?: string | null }): Promise<boolean> {
  if (!(await flagOn(c, orgId, FLAG_CREDENTIAL_EVENTS))) return false;
  const evidenceId = `rcred:${row.id}`;
  const validUntil = rowToCredential(row as never).expiresOn ?? null; // a PostgreSQL date read as its local calendar day (never shifted by toISOString)
  const payload: Record<string, unknown> = {
    evidenceId, subjectType: "PROFESSIONAL", subjectRef: row.staff_ref, orgRef: orgId, product: "RADIOLOGY", credentialKind: KIND[row.kind] ?? "OTHER", status,
    ...(validUntil ? { validUntil } : {}), verificationSource: "HUMAN", at: ctx.at, eventVersion: 1, correlationId: `kiorly-radiology:${orgId}`, causationId: `${evidenceId}:${status}`,
    actor: status === "EXPIRING" || status === "EXPIRED" ? { type: "SYSTEM" } : { type: "OPS", ...(ctx.actorRef ? { ref: ctx.actorRef.slice(0, 128) } : {}) },
  };
  // one event per credential, status and validity date: a re-raised alert or a replay changes nothing
  const key = `${CREDENTIAL_EVENT}:${evidenceId}:${status}:${validUntil ?? "-"}`;
  await emitOutboxEvent(c, { eventId: randomUUID(), name: CREDENTIAL_EVENT, occurredAt: ctx.at, tenantId: orgId, idempotencyKey: key, payload } as never,
    { aggregates: RADIOLOGY_AGGREGATES, contract: contractPort, routed: new Set([CREDENTIAL_EVENT]), strict: true, conflictTarget: "idempotency_key" } as never);
  return true;
}
