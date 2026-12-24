import type { CoachingCard, Playbook } from "@unify/shared";
import { FORBIDDEN_PHONES, FORBIDDEN_PLACES, FORBIDDEN_STATS } from "./brand.js";

const FORBIDDEN_PHRASES = [
  "before i do, are you still planning to sell",
  "before i do — are you still planning to sell",
  "what's the benefit to using that agent",
  "better/cheaper/faster",
  "i'm already going to be in the area",
  "i am already going to be in the area",
  "i'm already in the area tomorrow",
  "usually when people want to talk to their spouse",
  ...FORBIDDEN_PHONES.map((p) => p.toLowerCase()),
  ...FORBIDDEN_STATS.map((s) => s.toLowerCase()),
  ...FORBIDDEN_PLACES.map((s) => s.toLowerCase()),
];

export function containsForbiddenLanguage(text: string): boolean {
  const lower = text.toLowerCase();
  return FORBIDDEN_PHRASES.some((phrase) => lower.includes(phrase));
}

export function sanitizeText(text: string): string {
  let next = text;
  for (const phone of FORBIDDEN_PHONES) {
    next = next.replaceAll(phone, "(609) 757-9647");
  }
  return next;
}

export function sanitizePlaybook(playbook: Playbook): Playbook {
  return {
    ...playbook,
    responses: playbook.responses
      .map(sanitizeText)
      .filter(
        (line: string) =>
          !containsForbiddenLanguage(line) || playbook.category === "dnc" || playbook.category === "representation",
      ),
    followUpQuestion: sanitizeText(playbook.followUpQuestion),
    body: playbook.body ? sanitizeText(playbook.body) : playbook.body,
    complianceNote: playbook.complianceNote ? sanitizeText(playbook.complianceNote) : playbook.complianceNote,
  };
}

export function sanitizeCard(card: CoachingCard): CoachingCard {
  const responses = card.responses
    .map(sanitizeText)
    .filter((line: string) => {
      const lower = line.toLowerCase();
      if (card.category === "dnc" && lower.includes("still planning to sell")) return false;
      if (card.complianceAction === "respect-representation" && lower.includes("benefit")) return false;
      return !containsForbiddenLanguage(line) || card.category === "dnc" || card.category === "representation";
    });

  return {
    ...card,
    responses: responses.length > 0 ? responses.slice(0, 3) : card.responses.slice(0, 3).map(sanitizeText),
    followUpQuestion: sanitizeText(card.followUpQuestion),
    tonalityCue: sanitizeText(card.tonalityCue),
    complianceNote: card.complianceNote ? sanitizeText(card.complianceNote) : card.complianceNote,
  };
}

export function normalizeUtterance(text: string): string {
  return text.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ").trim();
}

export function isDncUtterance(text: string): boolean {
  const t = normalizeUtterance(text);
  return (
    /\b(stop calling|do not call|don't call|dont call|remove me|take me off|do not contact|don't contact|leave me alone|put me on (the )?do not call)\b/.test(
      t,
    ) || t === "stop" || t.includes("stop calling me")
  );
}

export function isSignedOrListedUtterance(text: string): boolean {
  const t = normalizeUtterance(text);
  return /\b(signed with|already signed|we signed|listing agreement|currently listed|already listed|we're listed|we are listed|under contract with|exclusive with|on the market with)\b/.test(
    t,
  );
}

export function isValuationOrCompensationUtterance(text: string): boolean {
  const t = normalizeUtterance(text);
  return /\b(what('?s| is) (my |the )?(home|house|it) worth|tell me what my home is worth|give me a value|cma|commission|how much do you charge|cut your commission|flat fee|charge me)\b/.test(
    t,
  );
}

export function isHardNo(text: string): boolean {
  const t = normalizeUtterance(text);
  return /^(no|nope|not interested|no thanks|no thank you)([.!]|$)/.test(t) || t === "not interested";
}

export function isTimingUtterance(text: string): boolean {
  const t = normalizeUtterance(text);
  return (
    /\b((don't|do not|didn't|did not|dont|didnt) want to sell( now| right now| yet)?)\b/.test(t) ||
    /\bnot looking to sell (right now|now|yet)\b/.test(t) ||
    /\bnot ready to sell\b/.test(t) ||
    /\bnot ready( yet| right now)?\b/.test(t)
  );
}
