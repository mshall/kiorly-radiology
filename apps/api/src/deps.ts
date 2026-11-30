import type { Attestor, PacsAdapter, PatientPort, PayPort, NotificationPort } from "@kiorly/radiology-domain";
import type { Db } from "./db.ts";
import type { TokenService } from "./auth.ts";

export interface Deps {
  db: Db; attestor: Attestor; pacs: PacsAdapter; patients: PatientPort; pay: PayPort; notify: NotificationPort;
  tokens: TokenService; imageSecret: string; now: () => string;
  /** HMAC key for the National ID blind index (RM_IDENTITY_KEY, 16+ characters). Optional: without it a National ID is refused with NATIONAL_ID_NOT_CONFIGURED. */
  identityKey?: string;
}
