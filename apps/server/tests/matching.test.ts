import { describe, expect, it } from "vitest";
import { evaluateUtterance } from "../src/coaching.js";
import { SEED_PLAYBOOKS } from "../src/seedPlaybooks.js";
import { containsForbiddenLanguage } from "../src/guardrails.js";

const ctx = { sessionId: "s1", noCount: 0 };

function coach(text: string, noCount = 0) {
  return evaluateUtterance(text, SEED_PLAYBOOKS, { sessionId: "s1", noCount });
}

describe("playbook matching across APG objection categories", () => {
  const cases: Array<[string, string]> = [
    ["I'm not looking to give it away, okay?", "price"],
    ["I need to talk to my wife first", "spouse"],
    ["I have an agent already", "agent"],
    ["Our last agent sucked and it didn't sell", "expired"],
    ["We're selling it ourselves", "fsbo"],
    ["I just wanted to know the value, I'm not interested in selling", "no-plans"],
    ["I'm not in any big hurry", "timing"],
    ["didn't want to sell now", "timing"],
    ["I don't want to sell now", "timing"],
    ["We're not looking to sell right now", "timing"],
    ["I'm not ready to sell", "timing"],
    ["The other agent said he'd charge me 2%", "commission"],
    ["Who's calling?", "gatekeeper"],
    ["I just want a cash offer, send me over an offer", "other"],
    ["I can't maintain it and it needs work", "repairs"],
  ];

  it.each(cases)("matches %s to %s", (utterance, category) => {
    const { card } = coach(utterance);
    expect(card.category).toBe(category);
    expect(card.responses.length).toBeGreaterThanOrEqual(2);
    expect(card.responses.length).toBeLessThanOrEqual(3);
    expect(card.frameworkName).toBeTruthy();
    expect(card.followUpQuestion).toBeTruthy();
    expect(card.tonalityCue).toBeTruthy();
  });

  it("honors DNC immediately and never asks if they are still planning to sell", () => {
    const { card } = coach("Stop calling me and remove me from your list");
    expect(card.category).toBe("dnc");
    expect(card.complianceAction).toBe("log-dnc");
    const blob = `${card.responses.join(" ")} ${card.followUpQuestion}`.toLowerCase();
    expect(blob).not.toContain("still planning to sell");
    expect(blob).not.toContain("before i do");
    expect(card.fubPrompt?.toLowerCase()).toContain("do not contact");
  });

  it("respects signed or listed representation and skips the benefit-selling loop", () => {
    const { card } = coach("We already signed with an agent and the house is currently listed");
    expect(card.category).toBe("representation");
    expect(card.complianceAction).toBe("respect-representation");
    const blob = card.responses.join(" ").toLowerCase();
    expect(blob).not.toContain("benefit to using that agent");
    expect(blob).not.toContain("second opinion");
  });

  it("never quotes commission or home value and refers to the agent", () => {
    const fee = coach("How much do you charge?").card;
    expect(fee.complianceAction).toBe("refer-to-agent");
    expect(fee.responses.join(" ").toLowerCase()).not.toMatch(/\b\d+(\.\d+)?%/);

    const value = coach("Just tell me what my home is worth").card;
    expect(["valuation", "other", "price"]).toContain(value.category);
    expect(value.responses.join(" ").toLowerCase()).toMatch(/agent/);
    expect(value.responses.join(" ")).not.toMatch(/\$\d/);
  });

  it("lets the lead go after a second no", () => {
    const first = coach("No");
    expect(first.noCount).toBe(1);
    expect(first.card.detected.toLowerCase()).toContain("first no");
    const second = coach("Not interested", first.noCount);
    expect(second.card.complianceAction).toBe("end-call");
    expect(second.card.responses.join(" ").toLowerCase()).not.toContain("what if");
  });

  it("keeps forbidden APG stats, phones, and Detroit references out of seed cards", () => {
    for (const playbook of SEED_PLAYBOOKS) {
      const blob = JSON.stringify(playbook);
      expect(blob).not.toContain("(609) 438-8744");
      expect(blob).not.toContain("(866) 201-6210");
      expect(blob).not.toContain("800 families");
      expect(blob).not.toContain("Detroit");
      if (playbook.category === "dnc") {
        expect(blob.toLowerCase()).not.toContain("still planning to sell?");
        expect(playbook.responses.join(" ").toLowerCase()).not.toContain("before i do");
      } else {
        expect(containsForbiddenLanguage(blob)).toBe(false);
      }
    }
  });
});
