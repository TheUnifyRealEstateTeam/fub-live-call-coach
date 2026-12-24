import type { CoachingCard } from "./index.js";

export type CoachInputSource = "live-audio" | "manual";

export const SPECIFIC_CARD_HOLD_MS = 10_000;
export const GENERIC_CARD_HOLD_MS = 8_000;

const GENERIC_LABELS = new Set(["Keep Listening", "Suggested Line", "Next Question"]);

export function isComplianceCoachingCard(card: CoachingCard): boolean {
  if (card.kind === "compliance") return true;
  if (card.complianceAction && card.complianceAction !== "none") return true;
  if (card.category === "dnc" || card.category === "representation") return true;
  if (card.badge === "red") return true;
  return false;
}

export function isGenericCoachingCard(card: CoachingCard): boolean {
  if (isComplianceCoachingCard(card)) return false;
  if (card.shortLabel && GENERIC_LABELS.has(card.shortLabel)) return true;
  if (!card.playbookId && (card.category === "discovery" || card.detected.startsWith("Keep them talking"))) {
    return true;
  }
  return false;
}

export function isSpecificCoachingCard(card: CoachingCard): boolean {
  if (isComplianceCoachingCard(card) || isGenericCoachingCard(card)) return false;
  return Boolean(card.playbookId) || card.kind === "objection" || Boolean(card.shortLabel);
}

export function cardHoldMs(card: CoachingCard): number {
  if (isComplianceCoachingCard(card)) return 0;
  if (isSpecificCoachingCard(card)) return SPECIFIC_CARD_HOLD_MS;
  return GENERIC_CARD_HOLD_MS;
}

export function latestCoachingCardFromEvents(
  events: Array<{ type: string; card?: CoachingCard }>,
): CoachingCard | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "coaching.card" && event.card) return event.card;
  }
  return null;
}

export function shouldReplaceCoachingCard(
  current: CoachingCard | null | undefined,
  incoming: CoachingCard,
  options: {
    now?: number;
    source?: CoachInputSource;
    pinned?: boolean;
  } = {},
): boolean {
  if (!current) return true;
  const source = options.source ?? "manual";
  if (source === "manual") return true;
  if (isComplianceCoachingCard(incoming)) return true;
  if (options.pinned) return false;
  if (isGenericCoachingCard(current) && isSpecificCoachingCard(incoming)) return true;
  const holdMs = cardHoldMs(current);
  if (holdMs <= 0) return true;
  const shownAt = Date.parse(current.createdAt);
  if (!Number.isFinite(shownAt)) return true;
  const now = options.now ?? Date.now();
  return now - shownAt >= holdMs;
}
