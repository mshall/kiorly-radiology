import { EncryptedQueue } from "./queue.ts";

/** Per device model: what was actually tested. Nothing is ever HARDWARE_VALIDATED by code; it is set by a human with evidence. */
export type ValidationStatus = "NOT_VALIDATED" | "SIMULATED" | "PROTOCOL_TESTED" | "HARDWARE_VALIDATED";
export interface CompatEntry { connector: string; model: string; operations: readonly string[]; status: ValidationStatus; evidenceRef: string | null }

export class GatewayError extends Error { readonly code: string; constructor(code: string, m: string) { super(m); this.name = "GatewayError"; this.code = code; } }

const ALLOWED_CONFIG_KEYS = new Set(["batchSize", "flushIntervalSeconds", "logLevel", "connectorEnabled"]);
const CONTROL_WORDS = /^(device|control|shutdown|restart_device|start_scan|expose|move|calibrate|firmware)/i;

export interface GatewayDeps { queue: EncryptedQueue; send: (env: { id: string; connector: string; deviceId: string; payload: string; contentHash: string }) => Promise<void>; now: () => number }

/**
 * Outbound-only agent core. It never listens for inbound connections from the internet and never controls a device:
 * remote configuration is limited to an allow-list of connector settings; any control-like key is refused.
 */
export class Gateway {
  private readonly d: GatewayDeps;
  readonly compat: CompatEntry[] = [];
  private devices = new Map<string, { connector: string; model: string; registeredAt: number; lastSeen: number }>();
  private config: Record<string, unknown> = { batchSize: 20, flushIntervalSeconds: 5, logLevel: "info", connectorEnabled: true };
  private lastFlushOk: number | null = null; private lastFlushError: string | null = null;
  constructor(d: GatewayDeps) { this.d = d; }

  registerCompat(e: CompatEntry) {
    if (e.status === "HARDWARE_VALIDATED" && !e.evidenceRef) throw new GatewayError("EVIDENCE_REQUIRED", "HARDWARE_VALIDATED needs an evidence reference");
    if (e.status === "SIMULATED" && !e.operations.length) throw new GatewayError("NO_OPERATIONS", "list the operations that were simulated");
    this.compat.push(e);
  }
  registerDevice(deviceId: string, connector: string, model: string) {
    const c = this.compat.find((x) => x.connector === connector && x.model === model);
    if (!c) throw new GatewayError("UNKNOWN_DEVICE_MODEL", `${connector}/${model} is not in the compatibility matrix`);
    this.devices.set(deviceId, { connector, model, registeredAt: this.d.now(), lastSeen: this.d.now() });
    return { deviceId, status: c.status };
  }
  /** A message from a registered device. Returns false for a duplicate. Unregistered devices are rejected. */
  receive(deviceId: string, messageId: string, payload: string): boolean {
    const dev = this.devices.get(deviceId); if (!dev) throw new GatewayError("UNREGISTERED_DEVICE", deviceId);
    dev.lastSeen = this.d.now();
    return this.d.queue.enqueue({ id: messageId, connector: dev.connector, deviceId, payload }, this.d.now());
  }
  /** Pushes due messages to the cloud in order; stops at the first failure so ordering and backoff hold. */
  async flush(): Promise<{ sent: number; failed: number }> {
    const batch = this.d.queue.due(this.d.now()).slice(0, Number(this.config.batchSize)); let sent = 0;
    for (const env of batch) {
      try { await this.d.send({ id: env.id, connector: env.connector, deviceId: env.deviceId, payload: env.payload, contentHash: env.contentHash }); this.d.queue.ack(env.id); sent++; this.lastFlushOk = this.d.now(); this.lastFlushError = null; }
      catch (e) { this.d.queue.nack(env.id, this.d.now(), (e as Error).message); this.lastFlushError = (e as Error).message; return { sent, failed: 1 }; }
    }
    return { sent, failed: 0 };
  }
  applyRemoteConfig(patch: Record<string, unknown>) {
    for (const k of Object.keys(patch)) {
      if (CONTROL_WORDS.test(k)) throw new GatewayError("DEVICE_CONTROL_FORBIDDEN", `${k}: remote control of imaging equipment is not permitted`);
      if (!ALLOWED_CONFIG_KEYS.has(k)) throw new GatewayError("CONFIG_KEY_NOT_ALLOWED", k);
    }
    this.config = { ...this.config, ...patch };
  }
  /** Health heartbeat: counts and timestamps only, no payloads. */
  health() { return { devices: this.devices.size, queue: this.d.queue.stats(), lastFlushOk: this.lastFlushOk, lastFlushError: this.lastFlushError, listensForInbound: false as const }; }
}
