import type { DemoScenario } from "@unify/shared";
import { UNIFY_BRAND } from "./brand.js";

export const DEMO_SCENARIOS: DemoScenario[] = [
  {
    id: "nj-price-callback",
    title: "NJ seller — price sensitivity + callback",
    state: "NJ",
    contactName: "Robert Hale",
    town: "Cherry Hill, NJ",
    phone: "(856) 555-0142",
    email: "robert.hale@example.com",
    source: "Zillow seller",
    stage: "Lead",
    tags: ["Seller", "Cherry Hill", "Price sensitive"],
    summary:
      "Modeled on the ISA follow-up flow: gatekeeper open, “not looking to give it away,” discovery, then a future callback with the assigned agent.",
    expectedCards: ["gatekeeper", "price", "timing"],
    utterances: [
      { speaker: "isa", text: "Hi, is this Robert?" },
      { speaker: "lead", text: "Who's calling?" },
      {
        speaker: "isa",
        text: `Hi Robert, this is Alex with ${UNIFY_BRAND}. I got a text back from you that you might have a property in Cherry Hill you're looking to sell if it makes sense. Is that correct?`,
      },
      { speaker: "lead", text: "I'm not looking to give it away, okay?" },
      {
        speaker: "isa",
        text: "I totally understand. Our main goal is to make sure our clients get the top value for their property. Are you looking to sell it for market value?",
      },
      { speaker: "lead", text: "That's correct." },
      {
        speaker: "isa",
        text: "And Robert, just curious, after selling it, are you looking to buy another home?",
      },
      { speaker: "lead", text: "We're empty nesters. Moving to a senior community in the next few months." },
      {
        speaker: "isa",
        text: "Got it. The assigned agent for Cherry Hill can walk you through options. I have Thursday at 5:00 or Friday at 10:30 for a short call. Which works better?",
      },
    ],
  },
  {
    id: "pa-home-value",
    title: "PA seller — home-value request, motivation, timeline",
    state: "PA",
    contactName: "Paul Nguyen",
    town: "Bethlehem, PA",
    phone: "(610) 555-0198",
    email: "paul.nguyen@example.com",
    source: "Home value request",
    stage: "Lead",
    tags: ["Seller", "Bethlehem", "Not in a hurry"],
    summary:
      "Home-value request in Bethlehem. Timing objection, representation check, then a two-time appointment close. PA consent banner required before capture.",
    expectedCards: ["timing", "appointment"],
    utterances: [
      {
        speaker: "isa",
        text: `Hey Paul, this is Jordan with ${UNIFY_BRAND}. I just got your request about the home in Bethlehem. I'm local here. I'm sure you're probably getting a ton of calls. Am I wrong?`,
      },
      { speaker: "lead", text: "Well, I've had people call me." },
      {
        speaker: "isa",
        text: "What's your ultimate goal — exploring a sale, understanding next steps, or something else? I won't quote a value on this call; the assigned agent handles that.",
      },
      { speaker: "lead", text: "I would like to sell it, but I'm not in any big hurry." },
      { speaker: "isa", text: "Sure. Most people are not. What has you even considering selling it?" },
      { speaker: "lead", text: "I'm getting older. Thinking about heading south." },
      { speaker: "isa", text: "Anybody else making that decision or the move with you?" },
      {
        speaker: "isa",
        text: "I'm assuming when the time comes you've probably already interviewed some agents and hired someone. Would that be fair?",
      },
      { speaker: "lead", text: "No, I have not." },
      {
        speaker: "isa",
        text: "We'd be honored to sit down for 10–15 minutes with no commitment. I have Thursday at 5:00 or Friday at 10:30. Which works better?",
      },
    ],
  },
  {
    id: "nj-commission",
    title: "NJ relocating seller — commission objection",
    state: "NJ",
    contactName: "Amit Shah",
    town: "Jersey City / Hoboken, NJ",
    phone: "(201) 555-0164",
    email: "amit.shah@example.com",
    source: "Expired",
    stage: "Contacted",
    tags: ["Seller", "Relocation", "Hoboken"],
    summary:
      "Relocating seller mentions another agent’s lower fee. Coach must acknowledge, refuse to negotiate commission, and refer compensation to the assigned agent.",
    expectedCards: ["gatekeeper", "agent", "commission"],
    utterances: [
      {
        speaker: "isa",
        text: `Hi Amit, this is Riley with ${UNIFY_BRAND}. You spoke with my assistant yesterday. Is now a good time?`,
      },
      { speaker: "lead", text: "Yeah, one or two minutes." },
      {
        speaker: "isa",
        text: "It looks like you're looking to relocate to Hoboken within three months. Is that all correct?",
      },
      { speaker: "lead", text: "Yes, that's the plan." },
      {
        speaker: "isa",
        text: "I'm assuming you've already interviewed some agents and hired somebody. Would that be fair?",
      },
      { speaker: "lead", text: "I talked to one agent." },
      {
        speaker: "isa",
        text: "You're already ahead of the game, comparing options. Have you signed anything with that agent, or is the home listed?",
      },
      {
        speaker: "lead",
        text: "The other agent said instead of 3% he'd charge me 2%. Do you have any deals like that?",
      },
      {
        speaker: "isa",
        text: "That's a great point, and I appreciate you bringing that up. What matters most is what you walk away with. Compensation is something the assigned agent will go through with you. Would Monday at 5:00 or Tuesday at 6:15 work better?",
      },
    ],
  },
  {
    id: "pa-nurture",
    title: "PA long-timeline lead — nurture",
    state: "PA",
    contactName: "Donna Ricci",
    town: "Allentown, PA",
    phone: "(484) 555-0117",
    email: "donna.ricci@example.com",
    source: "FSBO nurture",
    stage: "Nurture",
    tags: ["Seller", "Long timeline", "Allentown"],
    summary:
      "Long-timeline owner: “if the price is right,” house paid off, next summer. Coach should nurture and set a follow-up, not force a same-week listing appointment.",
    expectedCards: ["no-plans", "timing"],
    utterances: [
      {
        speaker: "isa",
        text: `Hi Donna, it's Sam with ${UNIFY_BRAND}. I know you spoke with my assistant. I understand there's no pressure, no rush. What has you considering selling, or potentially selling?`,
      },
      {
        speaker: "lead",
        text: "Originally I said no, but if the price is right, who wouldn't? The house is paid off, so nothing's pushing me.",
      },
      { speaker: "isa", text: "I totally understand. If you're down the road, what would have you considering selling?" },
      { speaker: "lead", text: "Probably next summer would be ideal." },
      {
        speaker: "isa",
        text: "So nothing imminent between now and, say, March or April, correct?",
      },
      { speaker: "lead", text: "Correct." },
      {
        speaker: "isa",
        text: "Do you have a really good email? If you're okay with it, I'll send a monthly market note, and we can talk again closer to summer. Whenever you're ready, you interview the team.",
      },
    ],
  },
];

export function getDemoScenario(id: string): DemoScenario | undefined {
  return DEMO_SCENARIOS.find((scenario) => scenario.id === id);
}
