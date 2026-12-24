import type { CoachingCard } from "@unify/shared";

const LABELS: Record<string, string> = {
  dnc: "DNC - End Call",
  representation: "Signed Agent",
  spouse: "Spouse Objection",
  price: "Price Objection",
  agent: "Agent Objection",
  expired: "Expired Listing",
  fsbo: "FSBO Objection",
  "no-plans": "Not Selling",
  timing: "Timing Objection",
  commission: "Fee - Ask Agent",
  valuation: "Value - Ask Agent",
  gatekeeper: "Busy - Soft Ask",
  repairs: "Repairs Objection",
  other: "Lead Objection",
  cadence: "Second No",
  discovery: "Keep Listening",
  appointment: "Set Appointment",
  open: "Call Opening",
};

function firstTwoSentences(text: string): string {
  const clean = text
    .replace(/\[Your Name\]/g, "your Unify teammate")
    .replace(/\[Name\]/g, "there")
    .replace(/\s+/g, " ")
    .trim();
  const parts = clean.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [clean];
  return parts
    .slice(0, 2)
    .map((part) => part.trim())
    .join(" ")
    .slice(0, 180);
}

export function withLivePrompt(card: CoachingCard): CoachingCard {
  const compliance = card.complianceAction && card.complianceAction !== "none";
  let sayLine = firstTwoSentences(card.responses[0] || card.followUpQuestion || "Got it. Tell me a little more.");
  if (sayLine.length > 110) {
    sayLine = firstTwoSentences(sayLine.split(/(?<=[.!?])\s+/)[0] || sayLine);
  }
  if (card.category === "spouse") {
    sayLine = "Totally fair. Let's set a time that includes your spouse.";
  }
  let badge: CoachingCard["badge"] = "none";

  if (card.complianceAction === "log-dnc" || card.category === "dnc") {
    sayLine = "Understood. I'll remove you and we will not call again.";
    badge = "red";
  } else if (card.complianceAction === "respect-representation" || card.category === "representation") {
    sayLine = "Understood. I respect that, and I'll let you go.";
    badge = "red";
  } else if (card.category === "commission" || card.category === "valuation" || card.complianceAction === "refer-to-agent") {
    sayLine = "That's for the assigned agent. I don't quote that on this call.";
    badge = "amber";
  } else if (compliance) {
    badge = "amber";
  }

  return {
    ...card,
    sayLine,
    shortLabel: LABELS[card.category] || card.detected.split("/")[0].trim().slice(0, 22),
    badge,
  };
}
