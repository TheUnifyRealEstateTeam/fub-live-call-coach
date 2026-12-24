import { randomUUID } from "node:crypto";
import type { CoachingCard, Playbook } from "@unify/shared";
import {
  isDncUtterance,
  isHardNo,
  isSignedOrListedUtterance,
  isTimingUtterance,
  isValuationOrCompensationUtterance,
  normalizeUtterance,
  sanitizeCard,
} from "./guardrails.js";

export interface CoachContext {
  sessionId: string;
  noCount: number;
}

function scorePlaybook(utterance: string, playbook: Playbook): number {
  if (!playbook.enabled) return 0;
  const text = normalizeUtterance(utterance);
  let best = 0;
  for (const trigger of playbook.triggers) {
    const needle = normalizeUtterance(trigger);
    if (needle && text.includes(needle)) {
      best = Math.max(best, needle.length + playbook.priority);
    }
  }
  return best;
}

function cardFromPlaybook(
  sessionId: string,
  utterance: string,
  playbook: Playbook,
  extras?: Partial<CoachingCard>,
): CoachingCard {
  return sanitizeCard({
    id: randomUUID(),
    sessionId,
    utterance,
    detected: playbook.name,
    kind: playbook.kind === "objection" ? "objection" : playbook.kind === "stage" ? "stage" : "stage",
    category: playbook.category,
    frameworkName: playbook.frameworkName,
    frameworkStep: playbook.frameworkStep,
    responses: playbook.responses.slice(0, 3),
    followUpQuestion: playbook.followUpQuestion,
    tonalityCue: playbook.tonalityCue,
    complianceNote: playbook.complianceNote,
    playbookId: playbook.id,
    createdAt: new Date().toISOString(),
    ...extras,
  });
}

export function evaluateUtterance(
  utterance: string,
  playbooks: Playbook[],
  context: CoachContext,
): { card: CoachingCard; noCount: number } {
  const dnc = playbooks.find((p) => p.id === "obj-dnc");
  const listed = playbooks.find((p) => p.id === "obj-listed");
  const valuation = playbooks.find((p) => p.id === "obj-valuation");
  const commission = playbooks.find((p) => p.id === "obj-commission");

  if (isDncUtterance(utterance) && dnc) {
    return {
      noCount: context.noCount,
      card: cardFromPlaybook(context.sessionId, utterance, dnc, {
        kind: "compliance",
        detected: "Do Not Call / opt-out",
        complianceAction: "log-dnc",
        fubPrompt: "Log Do Not Contact in Follow Up Boss immediately. Do not dial this lead again.",
        followUpQuestion: "End the call now. No further prospecting questions.",
      }),
    };
  }

  if (isSignedOrListedUtterance(utterance) && listed) {
    return {
      noCount: context.noCount,
      card: cardFromPlaybook(context.sessionId, utterance, listed, {
        kind: "compliance",
        detected: "Signed agent or actively listed",
        complianceAction: "respect-representation",
        fubPrompt: "Log representation status (signed / listed) in Follow Up Boss and end the prospecting attempt.",
      }),
    };
  }

  if (isHardNo(utterance)) {
    const nextNo = context.noCount + 1;
    if (nextNo >= 2) {
      return {
        noCount: nextNo,
        card: sanitizeCard({
          id: randomUUID(),
          sessionId: context.sessionId,
          utterance,
          detected: "Second no — let them go",
          kind: "compliance",
          category: "cadence",
          frameworkName: "Unify Soft-Touch Cadence",
          frameworkStep: "Second no: clean exit",
          responses: [
            "Understood. I appreciate your time today.",
            "I'll make a note and let you go.",
            "Thanks again. Take care.",
          ],
          followUpQuestion: "End the call. Log disposition and next action in Follow Up Boss.",
          tonalityCue: "No third close. No pressure loop. Thank them and stop.",
          complianceNote: "First no gets one light-touch question. Second no lets them go cleanly.",
          complianceAction: "end-call",
          fubPrompt: "Log disposition, notes, and whether any follow-up is appropriate.",
          createdAt: new Date().toISOString(),
        }),
      };
    }

    const noPlans = playbooks.find((p) => p.id === "obj-noplans");
    if (noPlans) {
      return {
        noCount: nextNo,
        card: cardFromPlaybook(context.sessionId, utterance, noPlans, {
          detected: "First no — one light-touch question",
          frameworkStep: "One light-touch question, then respect the next answer",
          responses: [
            "Got it, I completely understand. Just out of curiosity, how long have you lived in the home?",
            "Makes sense. If you were to ever move, where do you think you would head next?",
          ],
          followUpQuestion: "Ask one light-touch question only. If they decline again, let them go.",
          complianceNote: "Do not run a three-close loop.",
        }),
      };
    }
  }

  if (isTimingUtterance(utterance)) {
    const timing = playbooks.find((p) => p.id === "obj-timing" && p.enabled);
    if (timing) {
      return {
        noCount: context.noCount,
        card: cardFromPlaybook(context.sessionId, utterance, timing),
      };
    }
  }

  if (isValuationOrCompensationUtterance(utterance)) {
    const target =
      /\b(commission|charge|flat fee)\b/.test(normalizeUtterance(utterance)) && commission
        ? commission
        : valuation ?? commission;
    if (target) {
      return {
        noCount: context.noCount,
        card: cardFromPlaybook(context.sessionId, utterance, target, {
          kind: "compliance",
          complianceAction: "refer-to-agent",
          fubPrompt: "Note the valuation or compensation question and assign the follow-up to the agent. Do not quote numbers.",
        }),
      };
    }
  }

  let winner: Playbook | undefined;
  let best = 0;
  for (const playbook of playbooks) {
    const score = scorePlaybook(utterance, playbook);
    if (score > best) {
      best = score;
      winner = playbook;
    }
  }

  if (winner) {
    const extras: Partial<CoachingCard> = {};
    if (winner.category === "commission" || winner.category === "valuation" || winner.category === "price") {
      extras.complianceAction = "refer-to-agent";
      extras.kind = winner.category === "price" ? "objection" : "compliance";
    }
    if (winner.category === "agent") {
      extras.complianceNote =
        winner.complianceNote ??
        "Ask whether they are signed or listed. If yes, respect representation and end the call.";
    }
    return {
      noCount: context.noCount,
      card: cardFromPlaybook(context.sessionId, utterance, winner, extras),
    };
  }

  return {
    noCount: context.noCount,
    card: sanitizeCard({
      id: randomUUID(),
      sessionId: context.sessionId,
      utterance,
      detected: "Keep them talking — discovery",
      kind: "stage",
      category: "discovery",
      frameworkName: "Loaay Seller Guide",
      frameworkStep: "90-Second Rule",
      responses: [
        "Got it. What has you considering a move, if anything?",
        "Where would you be heading if the timing ever made sense?",
        "No rush — I'm just trying to understand your situation.",
      ],
      followUpQuestion: "What would selling allow you to do?",
      tonalityCue: "The only goal early is to get them talking. One question at a time. Drop the energy.",
      createdAt: new Date().toISOString(),
    }),
  };
}
