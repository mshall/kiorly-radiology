import { createHmac } from "node:crypto";
import { DomainError } from "@kiorly/radiology-domain";
import type { NotificationPort, PacsAdapter, PayPort, PatientPort } from "@kiorly/radiology-domain";

/**
 * Adapters for RM_MODE=production. None of them pretends: when a dependency is not configured the call fails in the safe direction.
 *  - No PACS configured for the tenant: ingest and reconcile answer PACS_UNAVAILABLE (the exam waits in TRANSFER_FAILED; manual upload still works).
 *  - No notification provider: nothing is "delivered", so critical results show a delivery failure and the phone fallback applies.
 *  - No payment provider: cash is recorded; online payment is refused with PAY_NOT_CONFIGURED.
 */
export const noPacs: PacsAdapter = {
  name: "none", supports: [],
  async store() { throw new DomainError("PACS_UNAVAILABLE", "no PACS is configured for this centre"); },
  async findStudiesByAccession() { throw new DomainError("PACS_UNAVAILABLE", "no PACS is configured for this centre"); },
};
export const noPay: PayPort = {
  async createCharge() { throw new DomainError("PAY_NOT_CONFIGURED", "online payment is not configured"); },
  async refund() { throw new DomainError("PAY_NOT_CONFIGURED", "refunds through a payment provider are not configured"); },
};
/** Patient identity proof in production is a person checking a document, recorded as a method. A proof is accepted only in the documented shape; the identity engine (Passport scan) is the stronger path. */
export const manualIdentity: PatientPort = {
  async confirmIdentity(_key, proof) { const p = proof as { method?: string; checkedBy?: string } | null; return !!p && ["ID_SIGHTED", "PASSPORT_SCAN"].includes(String(p.method)) && !!p.checkedBy; },
  async findDuplicates() { return []; },
};
/** Signed webhook: POST {template, channel, recipientUserId, data, idempotencyKey} with `x-kiorly-signature: sha256=<hmac of the raw body>`. The receiver (Kiorly messaging) dedupes on the idempotency key. */
export function webhookNotifier(url: string, secret: string, fetchImpl: typeof fetch = fetch, timeoutMs = 5000): NotificationPort {
  if (!/^https:\/\//.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(url)) throw new Error("RM_NOTIFY_URL must be https");
  if (secret.length < 32) throw new Error("RM_NOTIFY_SECRET must be at least 32 characters");
  return {
    async send(i) {
      const body = JSON.stringify({ idempotencyKey: i.idempotencyKey, recipientUserId: i.recipientUserId, template: i.template, channel: i.channel, data: i.data });
      const res = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json", "x-kiorly-signature": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`, "idempotency-key": i.idempotencyKey }, body, signal: AbortSignal.timeout(timeoutMs) });
      return { delivered: res.ok };
    },
  };
}
export const unconfiguredNotifier: NotificationPort = { async send() { return { delivered: false }; } };
