import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CoachingCard, ServerMessage } from "@unify/shared";
import { CoachClient } from "../src/coachClient";

const card: CoachingCard = {
  id: "card-1",
  sessionId: "sess-1",
  utterance: "Take me off your list",
  detected: "Do not call",
  kind: "compliance",
  category: "dnc",
  frameworkName: "DNC",
  frameworkStep: "End call",
  responses: ["Understood. I'll take you off the list."],
  followUpQuestion: "",
  tonalityCue: "Calm",
  createdAt: "2026-12-24T00:00:00.000Z",
  sayLine: "Understood. I'll take you off the list.",
  shortLabel: "DNC - End Call",
};

function jsonResponse(body: unknown, ok = true): Response {
  return new Response(JSON.stringify(body), {
    status: ok ? 200 : 500,
    headers: { "Content-Type": "application/json" },
  });
}

describe("CoachClient HTTP coaching", () => {
  const received: ServerMessage[] = [];
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    received.length = 0;
    vi.useFakeTimers();
    vi.stubGlobal("window", {
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    });
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/coach/start") {
        return jsonResponse({
          sessionId: "sess-1",
          events: [
            {
              type: "session.started",
              sessionId: "sess-1",
              mode: "live-mic",
              state: "NJ",
              consent: {
                state: "NJ",
                regime: "one-party",
                recordingAllowedWithoutExtraConsent: true,
                bannerRequired: false,
                bannerTone: "info",
                title: "New Jersey",
                message: "One-party consent",
              },
            },
          ],
        });
      }
      if (url === "/api/coach/sess-1/message") {
        return jsonResponse({
          events: [{ type: "coaching.card", card }],
        });
      }
      if (url.startsWith("/api/coach/sess-1/events")) {
        return jsonResponse({ events: [] });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("delivers coaching.card from POST /message in live-mic mode without polling GET /events", async () => {
    const client = new CoachClient((message) => received.push(message));
    await client.send({
      type: "session.start",
      clientType: "web-dashboard",
      mode: "live-mic",
      state: "NJ",
    });
    await client.send({
      type: "transcript.utterance",
      sessionId: "sess-1",
      text: "Take me off your list",
      speaker: "lead",
      isFinal: true,
    });

    expect(received.some((event) => event.type === "coaching.card")).toBe(true);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/events"))).toBe(false);

    await vi.advanceTimersByTimeAsync(800);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/events"))).toBe(false);
    client.close();
  });

  it("keeps polling GET /events for demo HTTP sessions", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/coach/start") {
        return jsonResponse({
          sessionId: "sess-1",
          events: [{ type: "session.started", sessionId: "sess-1", mode: "demo", state: "NJ", consent: {} }],
        });
      }
      if (url === "/api/coach/sess-1/message") {
        return jsonResponse({ events: [{ type: "demo.status", sessionId: "sess-1", demoId: "nj-price-callback", status: "playing", index: 1, total: 4 }] });
      }
      if (url.startsWith("/api/coach/sess-1/events")) {
        return jsonResponse({
          events: [{ type: "coaching.card", card }],
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    });

    const client = new CoachClient((message) => received.push(message));
    await client.send({
      type: "session.start",
      clientType: "web-dashboard",
      mode: "demo",
      state: "NJ",
      demoId: "nj-price-callback",
    });
    await client.send({ type: "demo.control", sessionId: "sess-1", action: "play" });
    expect(received.some((event) => event.type === "demo.status")).toBe(true);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/events"))).toBe(false);

    await vi.advanceTimersByTimeAsync(400);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/api/coach/sess-1/events?after="))).toBe(true);
    expect(received.some((event) => event.type === "coaching.card")).toBe(true);
    client.close();
  });
});
