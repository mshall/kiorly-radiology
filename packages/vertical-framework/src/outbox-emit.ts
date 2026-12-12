/**
 * S24 merge (M1, wire and outbox): the contract port that Dental and Radiology `wire.ts` built identically from @kiorly/contracts, and the transactional
 * emit both `outbox.ts` files carried. The event row commits with the business change; it is queued for Kiorly (PENDING) only when the organisation is
 * connected AND the Kiorly receiver accepts the type, otherwise it is the local audit trail of domain events (SENT, LOCAL_ONLY). In test suites
 * (strict) every emission is validated against the published contract first. The contracts package is passed in, so this file has no dependency.
 * Table contract: outbox(org_id, idempotency_key, event jsonb, status, last_error) and organizations(id, kiorex).
 */
import type { SqlClient } from "./inbox-store.ts";
import { toWireEnvelope, type AggregateMap, type ContractPort, type LocalOutboxEvent } from "./outbox-wire.ts";

/** The three @kiorly/contracts exports a ContractPort needs. */
export interface ContractsModule {
  EVENT_SCHEMAS: unknown;
  validateEvent(type: string, envelope: unknown): unknown;
  signWebhook(i: { secret: string; body: string; eventType: string; eventId: string; clientKey?: string }): { headers: Record<string, string> };
}
export function contractPortFrom(m: ContractsModule): ContractPort {
  const schemas = m.EVENT_SCHEMAS as Record<string, { properties?: { data?: { properties?: Record<string, unknown> } } }>;
  return {
    dataFields: (t) => { const s = schemas[t]; return s ? Object.keys(s.properties?.data?.properties ?? {}) : null; },
    validate: (t, e) => { const r = m.validateEvent(t, e) as { valid: boolean; errors?: string[] }; return r.valid ? { valid: true } : { valid: false, errors: r.errors ?? [] }; },
    sign: (i) => m.signWebhook({ secret: i.secret, body: i.body, eventType: i.eventType, eventId: i.eventId, ...(i.clientKey ? { clientKey: i.clientKey } : {}) }),
  };
}

export interface EmitOptions {
  aggregates: AggregateMap; contract: ContractPort; routed: ReadonlySet<string>;
  /** Validate against the contract before writing (test suites: KX_CONTRACT_STRICT=1). */ strict: boolean;
  /** Extra reason to keep an event local (Radiology: a release without the patient's Kiorly reference). */ keepLocal?: (ev: LocalOutboxEvent) => boolean;
  /** Fills fields a local-only event legitimately lacks before the strict check (never written). */ strictFill?: (ev: LocalOutboxEvent, data: Record<string, unknown>) => void;
  /** Unique key of the outbox table ("idempotency_key" or "org_id, idempotency_key"). */ conflictTarget?: string;
}
export async function emitOutboxEvent(c: SqlClient, ev: LocalOutboxEvent, o: EmitOptions): Promise<"PENDING" | "LOCAL_ONLY"> {
  if (o.strict) {
    const env = toWireEnvelope(ev, o.aggregates, o.contract); o.strictFill?.(ev, env.data);
    const v = o.contract.validate(env.type, env);
    if (!v.valid) throw new Error(`CONTRACT_INVALID ${ev.name}: ${(v.errors ?? []).join("; ")}`);
  }
  const org = await c.query("select kiorex from organizations where id=$1", [ev.tenantId]);
  const local = org.rows[0]?.kiorex !== "CONNECTED" || !o.routed.has(ev.name) || !!o.keepLocal?.(ev);
  const target = o.conflictTarget ?? "org_id, idempotency_key";
  if (!/^[a-z_, ]+$/.test(target)) throw new Error("conflictTarget must be column names");
  await c.query(`insert into outbox(org_id,idempotency_key,event,status,last_error) values($1,$2,$3,$4,$5) on conflict (${target}) do nothing`, [ev.tenantId, ev.idempotencyKey ?? ev.eventId, JSON.stringify(ev), local ? "SENT" : "PENDING", local ? "LOCAL_ONLY" : null]);
  return local ? "LOCAL_ONLY" : "PENDING";
}

/** Contract aggregates of the vertical world-class events (contracts 1.56.0). */
export const VERTICAL_AGGREGATES: AggregateMap = {
  VerticalBookingHeld: ["VerticalBookingHold", "holdId"], VerticalBookingHoldResolved: ["VerticalBookingHold", "holdId"], FormSubmitted: ["FormSubmission", "submissionId"],
};
