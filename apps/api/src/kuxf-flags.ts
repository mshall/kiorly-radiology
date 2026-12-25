import { flagBlockedByControlPlane } from "./flag-snapshot-cache.ts";
import type { Tx } from "./db.ts";

/**
 * KUXF kill switches the Kiorly staff app reads from `GET /v1/mobile/bootstrap` `flags` (W436, follow-up of W404). Class Module, default ON, no launch lock, no gate.
 * They are not Radiology manifest flags (the manifest namespace is `radiology.*`), so they are evaluated here: ON unless the centre listed the key in its flags
 * config `disabled`, or the control-plane snapshot (through the last-known-good cache) switches it OFF globally or for the market. A snapshot that does not list the
 * key leaves it ON. The staff app treats an absent key as ON and only an explicit false as OFF, so every key is always written, true or false.
 * Nothing else is gated by them: they never change modules, entitlement, permissions or any clinical behaviour.
 */
export const KUXF_KILL_SWITCH_KEYS = ["kuxf.deep_links", "kuxf.barcode", "kuxf.offline", "kuxf.wallet", "kuxf.nfc"] as const;
export const isKuxfKillSwitch = (key: string): boolean => (KUXF_KILL_SWITCH_KEYS as readonly string[]).includes(key);

export async function kuxfFlags(c: Tx, orgId: string): Promise<Record<string, boolean>> {
  const row = (await c.query("select value from config_versions where org_id=$1 and key='flags' order by version desc limit 1", [orgId])).rows[0];
  const disabled = ((row?.value as { disabled?: string[] } | undefined)?.disabled ?? []) as string[];
  return Object.fromEntries(KUXF_KILL_SWITCH_KEYS.map((k) => [k, !disabled.includes(k) && !flagBlockedByControlPlane(k, false)]));
}
