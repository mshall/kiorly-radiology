import type { Attestor, PacsAdapter, PatientPort, PayPort, NotificationPort } from "@kiorly/radiology-domain";
import type { Db } from "./db.ts";
import type { TokenService } from "./auth.ts";

export interface Deps {
  db: Db; attestor: Attestor; pacs: PacsAdapter; patients: PatientPort; pay: PayPort; notify: NotificationPort;
  tokens: TokenService; imageSecret: string; now: () => string;
}
