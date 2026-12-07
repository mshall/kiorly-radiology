/**
 * ADR-110 Radiology adapter (evaluate-only).
 *
 * Mirrors Clinic / Pharmacy `evaluateQuietly`: flag OFF (default) → null; never
 * blocks care; never sends WhatsApp/SMS / never calls MessagingHub.
 * Full `@kiorex/engines` patientMarketplaceAcquisition parity lands when Radiology
 * pins engines ≥ 0.15; until then ON + eligible path stays a fail-closed scaffold.
 *
 * Flatter ESM API (no Nest): callable service + optional flag reader.
 */

export const MARKETPLACE_ACQUISITION_FLAG = "radiology.marketplace_acquisition";
export const MARKETPLACE_ACQUISITION_ADAPTER_STATUS = "BUILT" as const;

export type AcquisitionEligibilityScaffold = {
  eligible: boolean;
  reasons: string[];
  nextState: string;
  requiresGuardian: boolean;
};

export type FlagReader = {
  isEnabled: (key: string, ctx?: { orgId?: string; market?: string }) => boolean;
};

const LOG_PREFIX = "MarketplaceAcquisitionEvaluate";

export class MarketplaceAcquisitionEvaluateService {
  private readonly flags?: FlagReader;
  constructor(flags?: FlagReader) {
    this.flags = flags;
  }

  afterLocalRegistration(input: {
    orgId: string;
    patientId: string;
    market?: string;
    dob?: Date | null;
    phoneVerified?: boolean;
  }): void {
    void this.evaluateQuietly(input).catch((e) => {
      console.warn(`${LOG_PREFIX}: marketplace acquisition evaluate skipped: ${(e as Error)?.message ?? e}`);
    });
  }

  async evaluateQuietly(input: {
    orgId: string;
    patientId: string;
    market?: string;
    dob?: Date | null;
    phoneVerified?: boolean;
  }): Promise<AcquisitionEligibilityScaffold | null> {
    try {
      if (!this.flags?.isEnabled(MARKETPLACE_ACQUISITION_FLAG, { orgId: input.orgId, market: input.market })) {
        return null;
      }
      const engines = await import("@kiorex/engines").catch(() => null);
      const pma = (engines as {
        patientMarketplaceAcquisition?: {
          mergeAcquisitionConfig: (p?: object) => { enabled: boolean; operatingMode: string };
          evaluateAcquisitionEligibility: (i: Record<string, unknown>) => AcquisitionEligibilityScaffold;
        };
      } | null)?.patientMarketplaceAcquisition;
      if (!pma) {
        console.warn(`${LOG_PREFIX}: marketplace acquisition evaluate: engines PMA unavailable; returning not-eligible scaffold`);
        return {
          eligible: false,
          reasons: ["ACQUISITION_DISABLED"],
          nextState: "NOT_ELIGIBLE",
          requiresGuardian: false,
        };
      }
      const cfg = pma.mergeAcquisitionConfig({ enabled: true, operatingMode: "CONSENT_BASED" });
      return pma.evaluateAcquisitionEligibility({
        config: cfg,
        marketCode: (input.market ?? "EG").toUpperCase(),
        vertical: "RADIOLOGY",
        dateOfBirth: input.dob ? input.dob.toISOString().slice(0, 10) : null,
        contactVerified: input.phoneVerified !== false,
        messagingConsentForInviteChannel: false,
        priorInvitationCount: 0,
        patientOptedOut: false,
        alreadyLinkedToKiorex: false,
      });
    } catch (e) {
      console.warn(`${LOG_PREFIX}: marketplace acquisition evaluate failed open: ${(e as Error)?.message ?? e}`);
      return null;
    }
  }
}

/** Convenience for call sites that do not hold a service instance. */
export async function evaluateQuietly(
  input: {
    orgId: string;
    patientId: string;
    market?: string;
    dob?: Date | null;
    phoneVerified?: boolean;
  },
  flags?: FlagReader,
): Promise<AcquisitionEligibilityScaffold | null> {
  return new MarketplaceAcquisitionEvaluateService(flags).evaluateQuietly(input);
}
