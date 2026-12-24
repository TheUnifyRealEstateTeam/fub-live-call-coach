import { describe, expect, it } from "vitest";
import { evaluateUtterance } from "../src/coaching.js";
import { withLivePrompt } from "../src/livePrompt.js";
import { SEED_PLAYBOOKS } from "../src/seedPlaybooks.js";
import { parseFubPanelSearch } from "@unify/shared";

describe("short live prompts", () => {
  it("turns a spouse objection into one short say line", () => {
    const { card } = evaluateUtterance("Talk to my spouse", SEED_PLAYBOOKS, { sessionId: "s", noCount: 0 });
    const live = withLivePrompt(card);
    expect(live.shortLabel).toBe("Spouse Objection");
    expect(live.sayLine?.split(/[.!?]/).filter(Boolean).length).toBeLessThanOrEqual(2);
    expect((live.sayLine ?? "").length).toBeLessThan(180);
  });

  it("marks DNC and signed-agent exits with a short red line", () => {
    const dnc = withLivePrompt(evaluateUtterance("Take me off your list", SEED_PLAYBOOKS, { sessionId: "s", noCount: 0 }).card);
    expect(dnc.shortLabel).toBe("DNC - End Call");
    expect(dnc.badge).toBe("red");
    expect(dnc.sayLine).toContain("will not call again");
    expect(withLivePrompt({ ...dnc, responses: ["Hi, this is [Your Name] with Unify."] }).sayLine).not.toContain("[");
    expect(
      withLivePrompt({
        ...dnc,
        category: "buyer-agent",
        complianceAction: "none",
        responses: ["That's great, everybody knows a real estate agent. So tell me, what brings you to [Area]?"],
      }).sayLine,
    ).not.toContain("[");

    const signed = withLivePrompt(
      evaluateUtterance("We already signed with an agent and the house is currently listed", SEED_PLAYBOOKS, {
        sessionId: "s",
        noCount: 0,
      }).card,
    );
    expect(signed.badge).toBe("red");
    expect(signed.sayLine?.toLowerCase()).toContain("let you go");
  });

  it("reads a Follow Up Boss embedded context and plain query fallback", () => {
    const context = Buffer.from(
      JSON.stringify({
        person: {
          id: 44,
          name: "Paul Nguyen",
          stage: "Lead",
          source: "Zillow",
          phones: [{ value: "6105550198" }],
          addresses: [{ state: "PA" }],
          tags: ["Seller"],
        },
      }),
    ).toString("base64");
    const fromContext = parseFubPanelSearch(`?context=${encodeURIComponent(context)}`);
    expect(fromContext.name).toBe("Paul Nguyen");
    expect(fromContext.state).toBe("PA");
    expect(fromContext.personId).toBe("44");

    const fromQuery = parseFubPanelSearch("?personId=9&name=Robert%20Hale&state=NJ&stage=Lead");
    expect(fromQuery.name).toBe("Robert Hale");
    expect(fromQuery.state).toBe("NJ");

    const nested = Buffer.from(
      JSON.stringify({
        person: { id: 77, firstName: "Melissa", lastName: "Hartman", stage: { id: 2, name: "Lead" } },
      }),
      "utf8",
    ).toString("base64");
    const fromNested = parseFubPanelSearch(`?context=${encodeURIComponent(nested)}`);
    expect(fromNested.name).toBe("Melissa Hartman");
    expect(fromNested.stage).toBe("Lead");
  });
});
