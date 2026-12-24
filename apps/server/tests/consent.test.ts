import { describe, expect, it } from "vitest";
import { getConsentStatus, requiresConsentAcknowledgement } from "../src/consent.js";

describe("PA/NJ consent logic", () => {
  it("treats New Jersey as one-party consent", () => {
    const nj = getConsentStatus("NJ");
    expect(nj.regime).toBe("one-party");
    expect(nj.bannerRequired).toBe(false);
    expect(nj.recordingAllowedWithoutExtraConsent).toBe(true);
    expect(requiresConsentAcknowledgement("NJ")).toBe(false);
  });

  it("treats Pennsylvania as all-party consent and requires a banner", () => {
    const pa = getConsentStatus("PA");
    expect(pa.regime).toBe("all-party");
    expect(pa.bannerRequired).toBe(true);
    expect(pa.bannerTone).toBe("danger");
    expect(pa.recordingAllowedWithoutExtraConsent).toBe(false);
    expect(requiresConsentAcknowledgement("PA")).toBe(true);
    expect(pa.message.toLowerCase()).toContain("pennsylvania");
  });
});
