import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  MARKETPLACE_ACQUISITION_FLAG,
  MarketplaceAcquisitionEvaluateService,
} from "./marketplace-acquisition-evaluate.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));

describe("Radiology marketplace acquisition evaluate-only adapter (ADR-110)", () => {
  it("flag key is radiology.marketplace_acquisition", () => {
    assert.equal(MARKETPLACE_ACQUISITION_FLAG, "radiology.marketplace_acquisition");
  });

  it("evaluateQuietly returns null when the launch-locked flag is OFF", async () => {
    const flags = { isEnabled: () => false };
    const svc = new MarketplaceAcquisitionEvaluateService(flags);
    const out = await svc.evaluateQuietly({ orgId: "o1", patientId: "p1", market: "EG" });
    assert.equal(out, null);
  });

  it("afterLocalRegistration never throws when evaluate fails (fail-open)", async () => {
    const flags = {
      isEnabled: () => {
        throw new Error("flags down");
      },
    };
    const svc = new MarketplaceAcquisitionEvaluateService(flags);
    assert.doesNotThrow(() => {
      svc.afterLocalRegistration({ orgId: "o1", patientId: "p1" });
    });
    await new Promise((r) => setTimeout(r, 20));
  });

  it("has no send method and no MessagingHub import", () => {
    const svc = new MarketplaceAcquisitionEvaluateService({ isEnabled: () => false });
    assert.equal(typeof (svc as { dispatchSend?: unknown }).dispatchSend, "undefined");
    assert.equal(typeof (svc as { send?: unknown }).send, "undefined");
    const src = readFileSync(join(__dirname, "marketplace-acquisition-evaluate.ts"), "utf8");
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(code, /from ["'][^"']*messaging|MessagingHub|sendWhatsApp|\.sentAt\b/);
  });
});
