/**
 * E46 outbound side, shared by every vertical in this repository: turns a product's local outbox event into the published contract envelope
 * ({eventId,type,aggregateType,aggregateId,occurredAt,data}), keeps only the fields the contract schema declares (a local key such as patientKey never
 * leaves by accident), validates it against the contract and signs it with the Kiorly webhook scheme. The contract package is injected (ContractPort),
 * so this file has no dependency. A refusal that retrying cannot fix (contract mismatch, 4xx other than 408/429) is a PermanentDeliveryError: dead at once.
 */
export interface LocalOutboxEvent { eventId: string; name: string; version?: string; occurredAt: string; tenantId: string; idempotencyKey?: string; payload: Record<string, unknown> }
export interface WireEnvelope { eventId: string; type: string; aggregateType: string; aggregateId: string; occurredAt: string; data: Record<string, unknown> }
/** event name -> [contract aggregateType, payload field that holds the aggregate id] */
export type AggregateMap = Readonly<Record<string, readonly [string, string]>>;

export interface ContractPort {
  /** Declared data fields of the published schema, or null when the type is not in the contract. */
  dataFields(type: string): readonly string[] | null;
  validate(type: string, envelope: unknown): { valid: boolean; errors?: string[] };
  sign(i: { secret: string; body: string; eventType: string; eventId: string; clientKey?: string }): { headers: Record<string, string> };
}

export class PermanentDeliveryError extends Error {
  readonly permanent = true;
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

/** Maps and filters. Throws PermanentDeliveryError when the event is not in the contract or has no aggregate mapping. */
export function toWireEnvelope(ev: LocalOutboxEvent, map: AggregateMap, contract: ContractPort): WireEnvelope {
  const agg = map[ev.name]; const fields = contract.dataFields(ev.name);
  if (!agg || !fields) throw new PermanentDeliveryError("NOT_IN_CONTRACT", `${ev.name} is not a published contract event`);
  const aggregateId = ev.payload[agg[1]];
  if (typeof aggregateId !== "string" || !aggregateId) throw new PermanentDeliveryError("CONTRACT_INVALID", `${ev.name} has no ${agg[1]}`);
  const data: Record<string, unknown> = {};
  for (const f of fields) if (ev.payload[f] !== undefined && f !== "aggregateType" && f !== "aggregateId") data[f] = ev.payload[f];
  return { eventId: ev.eventId, type: ev.name, aggregateType: agg[0], aggregateId, occurredAt: ev.occurredAt, data };
}

export interface SignedSenderOptions { url: string; secret: string; clientKey?: string; timeoutMs?: number; fetch?: typeof fetch }

/** A sender for dispatchOutbox: validate, sign, POST. 2xx is delivered; 408, 429 and 5xx or a network failure retry; any other 4xx is permanent. */
export function signedWebhookSender(o: SignedSenderOptions, map: AggregateMap, contract: ContractPort): (ev: unknown) => Promise<void> {
  if (!/^https?:\/\//.test(o.url)) throw new Error("outbound webhook url must be http(s)");
  if (!o.secret || o.secret.length < 16) throw new Error("outbound webhook secret must be at least 16 characters");
  const f = o.fetch ?? fetch;
  return async (raw: unknown) => {
    const env = toWireEnvelope(raw as LocalOutboxEvent, map, contract);
    const v = contract.validate(env.type, env);
    if (!v.valid) throw new PermanentDeliveryError("CONTRACT_INVALID", `${env.type}: ${(v.errors ?? []).slice(0, 2).join("; ")}`.slice(0, 180));
    const body = JSON.stringify(env);
    const { headers } = contract.sign({ secret: o.secret, body, eventType: env.type, eventId: env.eventId, ...(o.clientKey ? { clientKey: o.clientKey } : {}) });
    let res: Response;
    try { res = await f(o.url, { method: "POST", headers, body, signal: AbortSignal.timeout(o.timeoutMs ?? 10_000) }); }
    catch (e) { throw new Error(`NETWORK: ${(e as Error).name}`); }
    if (res.status >= 200 && res.status < 300) return;
    if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw new PermanentDeliveryError(`HTTP_${res.status}`, `receiver refused with ${res.status}`);
    throw new Error(`HTTP_${res.status}`);
  };
}
