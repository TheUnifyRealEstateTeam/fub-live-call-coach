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
  "buyer-framework": "Buyer Qualify",
  "objection-framework": "Handle Objection",
  "buyer-lead-source": "Buyer First Call",
  "buyer-close": "Buyer Consult",
  "buyer-agency": "Buyer Agreement",
  "seller-framework": "Seller Discovery",
  "seller-cash-offer": "Cash Offer",
  "seller-investor": "Investor Lead",
  "seller-probate": "Probate / Estate",
  "open-house": "Open House",
  sphere: "Sphere / Referral",
  "listing-appointment": "Listing Consult",
  "buyer-agent": "Buyer Has Agent",
  "lead-source-question": "Lead Source Ask",
  "already-bought": "Already Bought",
  browsing: "Just Browsing",
  busy: "Can't Talk Now",
  proxy: "Looking for Other",
  "buyer-finance": "Buyer Financing",
  "buyer-decision": "Buyer Decision",
  "seller-activity": "No Offers Yet",
  credibility: "Need to Think",
};

function firstTwoSentences(text: string): string {
  const clean = text
    .replace(/\[Your Name\]/g, "your Unify teammate")
    .replace(/\[Name\]/g, "there")
    .replace(/\[Area\]/g, "the area")
    .replace(/\[Town\]/g, "town")
    .replace(/\[Address\]/g, "that home")
    .replace(/\[Colleague\]/g, "your teammate")
    .replace(/\[Your Number\]/g, "(609) 757-9647")
    .replace(/\[ISA\]/g, "your Unify teammate")
    .replace(/\[[^\]]+\]/g, "")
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
