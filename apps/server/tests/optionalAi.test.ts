import { afterEach, describe, expect, it, vi } from "vitest";
import type { CoachingCard } from "@unify/shared";
import { evaluateUtterance } from "../src/coaching.js";
import { withLivePrompt } from "../src/livePrompt.js";
import { refineCoachingCard } from "../src/optionalAi.js";
import { SEED_PLAYBOOKS } from "../src/seedPlaybooks.js";

const OPENAI_KEY = "sk-test-openai-secret";
const ANTHROPIC_KEY = "sk-ant-test-secret";

afterEach(() => {
  delete process.env.OPENAI_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function discoveryCard(utterance: string): CoachingCard {
  return evaluateUtterance(utterance, SEED_PLAYBOOKS, { sessionId: "s1", noCount: 0 }).card;
}

describe("optional AI refinement", () => {
  it("falls back to Anthropic claude-haiku-4-5 when OpenAI returns non-200", async () => {
    process.env.OPENAI_API_KEY = OPENAI_KEY;
    process.env.ANTHROPIC_API_KEY = ANTHROPIC_KEY;
    const warnings: unknown[] = [];
    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warnings.push(args);
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("https://api.openai.com")) {
        return new Response("unauthorized", { status: 401 });
      }
      if (url.startsWith("https://api.anthropic.com")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
        expect(body.model).toBe("claude-haiku-4-5");
        return new Response(JSON.stringify({ content: [{ text: "Got it. What would a move change for you?" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const utterance = "The kids are still in school here.";
    const card = discoveryCard(utterance);
    expect(withLivePrompt(card).shortLabel).toBe("Keep Listening");

    const refined = await refineCoachingCard(card, utterance, true, [
      "Hi, this is Unify following up.",
      utterance,
    ]);

    expect(refined.sayLine).toBe("Got it. What would a move change for you?");
    expect(refined.shortLabel).toBe("Next Question");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const diagnostic = JSON.stringify(warnings);
    expect(diagnostic).toContain("OpenAI refine failed");
    expect(diagnostic).toContain("401");
    expect(diagnostic).not.toContain(OPENAI_KEY);
    expect(diagnostic).not.toContain(ANTHROPIC_KEY);
  });

  it("uses recent conversation lines and updates Keep Listening labels while locking compliance cards", async () => {
    process.env.OPENAI_API_KEY = OPENAI_KEY;
    const recentLines = [
      "Hi, I'm calling from Unify.",
      "We're just getting the house ready.",
      "The roof is only a few years old.",
      "We might stay another year.",
    ];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(url.startsWith("https://api.openai.com")).toBe(true);
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ content?: string }>;
      };
      const prompt = body.messages?.map((message) => message.content ?? "").join("\n") ?? "";
      for (const line of recentLines) expect(prompt).toContain(line);
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "That helps. What would make next year the right time?" } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const utterance = "We might stay another year.";
    const live = withLivePrompt(discoveryCard(utterance));
    expect(live.shortLabel).toBe("Keep Listening");
    expect(live.sayLine).toBeTruthy();

    const refined = await refineCoachingCard(discoveryCard(utterance), utterance, true, recentLines);
    expect(refined.sayLine).toBe("That helps. What would make next year the right time?");
    expect(refined.sayLine).not.toBe(live.sayLine);
    expect(refined.shortLabel).toBe("Next Question");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockClear();
    const statementFetch = vi.fn(async () => {
      return new Response(JSON.stringify({ choices: [{ message: { content: "Sounds like timing is the main piece." } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", statementFetch);
    const statement = await refineCoachingCard(discoveryCard(utterance), utterance, true, recentLines);
    expect(statement.sayLine).toBe("Sounds like timing is the main piece.");
    expect(statement.shortLabel).toBe("Suggested Line");

    const dnc = evaluateUtterance("Take me off your list", SEED_PLAYBOOKS, { sessionId: "s1", noCount: 0 }).card;
    const lockedFetch = vi.fn();
    vi.stubGlobal("fetch", lockedFetch);
    const locked = await refineCoachingCard(dnc, "Take me off your list", true, recentLines);
    expect(locked.category).toBe("dnc");
    expect(locked.sayLine).toBe("Understood. I'll remove you and we will not call again.");
    expect(locked.shortLabel).toBe("DNC - End Call");
    expect(lockedFetch).not.toHaveBeenCalled();
  });
});
