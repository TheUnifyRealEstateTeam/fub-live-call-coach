import type { ConsentStatus, UsState } from "@unify/shared";

export function getConsentStatus(state: UsState): ConsentStatus {
  if (state === "PA") {
    return {
      state: "PA",
      regime: "all-party",
      recordingAllowedWithoutExtraConsent: false,
      bannerRequired: true,
      bannerTone: "danger",
      title: "Pennsylvania — two-party / all-party consent",
      message:
        "Pennsylvania requires consent from every party before recording or transcribing a call. Confirm the lead has agreed before you start Demo playback of a live-style call or Live Mic capture.",
    };
  }

  return {
    state: "NJ",
    regime: "one-party",
    recordingAllowedWithoutExtraConsent: true,
    bannerRequired: false,
    bannerTone: "info",
    title: "New Jersey — one-party consent",
    message:
      "New Jersey is a one-party consent state. You may record or coach a call you are participating in. Still identify Unify Real Estate Team, brokered by eXp Realty, and honor any opt-out immediately.",
  };
}

export function requiresConsentAcknowledgement(state: UsState): boolean {
  return state === "PA";
}
