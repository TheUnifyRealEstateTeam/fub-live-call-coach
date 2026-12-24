import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CoachingCard, ServerMessage } from "@unify/shared";
import {
  GENERIC_CARD_HOLD_MS,
  SPECIFIC_CARD_HOLD_MS,
  shouldReplaceCoachingCard,
} from "@unify/shared";
import { withLivePrompt } from "../src/livePrompt.js";
import { evaluateUtterance } from "../src/coaching.js";
import { PlaybookStore } from "../src/playbookStore.js";
import { SEED_PLAYBOOKS } from "../src/seedPlaybooks.js";
import { SessionHub } from "../src/sessionHub.js";
import { loadSession, saveSession } from "../src/sessionStore.js";

afterEach(() => {
  vi.useRealTimers();
});

async function loadedStore() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "unify-hold-"));
  const store = new PlaybookStore(path.join(dir, "playbooks.json"));
  await store.load();
  return store;
}

async function startLiveSession(hub: SessionHub): Promise<string> {
  const sessionId = await hub.handle(
    {
      type: "session.start",
      clientType: "web-dashboard",
      mode: "live-mic",
      state: "NJ",
    },
    () => undefined,
  );
  if (!sessionId) throw new Error("session did not start");
  return sessionId;
}

async function utter(
  hub: SessionHub,
  sessionId: string,
  text: string,
  source: "live-audio" | "manual" = "live-audio",
): Promise<ServerMessage[]> {
  const events: ServerMessage[] = [];
  await hub.handle(
    {
      type: "transcript.utterance",
      sessionId,
      text,
      speaker: "lead",
      isFinal: true,
      source,
    },
    (payload) => events.push(payload),
  );
  return events;
}

function cards(events: ServerMessage[]): CoachingCard[] {
  return events.flatMap((event) => (event.type === "coaching.card" ? [event.card] : []));
}

function sampleCard(overrides: Partial<CoachingCard>): CoachingCard {
  return {
    id: "card",
    sessionId: "s1",
    utterance: "hello",
    detected: "Lead Objection",
    kind: "objection",
    category: "agent",
    frameworkName: "APG",
    frameworkStep: "Handle",
    responses: ["Got it."],
    followUpQuestion: "Are you signed?",
    tonalityCue: "Calm",
    playbookId: "obj-agent",
    createdAt: new Date("2026-12-24T00:00:00.000Z").toISOString(),
    sayLine: "Got it.",
    shortLabel: "Agent Objection",
    badge: "none",
    ...overrides,
  };
}

describe("coaching card hold rules", () => {
  it("holds a specific objection for 10s against a generic overwrite", () => {
    const current = sampleCard({ createdAt: "2026-12-24T00:00:00.000Z" });
    const generic = sampleCard({
      playbookId: undefined,
      kind: "stage",
      category: "discovery",
      detected: "Keep them talking — discovery",
      shortLabel: "Keep Listening",
    });
    const now = Date.parse(current.createdAt) + SPECIFIC_CARD_HOLD_MS - 1;
    expect(shouldReplaceCoachingCard(current, generic, { source: "live-audio", now })).toBe(false);
    expect(
      shouldReplaceCoachingCard(current, generic, {
        source: "live-audio",
        now: Date.parse(current.createdAt) + SPECIFIC_CARD_HOLD_MS,
      }),
    ).toBe(true);
  });

  it("holds a generic Suggested Line for 8s against another generic card, but upgrades immediately on a specific objection", () => {
    const current = sampleCard({
      playbookId: undefined,
      kind: "stage",
      category: "discovery",
      detected: "Keep them talking — discovery",
      shortLabel: "Suggested Line",
      createdAt: "2026-12-24T00:00:00.000Z",
    });
    const nextGeneric = sampleCard({
      playbookId: undefined,
      kind: "stage",
      category: "discovery",
      shortLabel: "Next Question",
    });
    const objection = sampleCard({ shortLabel: "Agent Objection" });
    const now = Date.parse(current.createdAt) + GENERIC_CARD_HOLD_MS - 1;
    expect(shouldReplaceCoachingCard(current, nextGeneric, { source: "live-audio", now })).toBe(false);
    expect(shouldReplaceCoachingCard(current, objection, { source: "live-audio", now })).toBe(true);
    expect(
      shouldReplaceCoachingCard(current, nextGeneric, {
        source: "live-audio",
        now: Date.parse(current.createdAt) + GENERIC_CARD_HOLD_MS,
      }),
    ).toBe(true);
  });

  it("lets compliance and manual input bypass the hold", () => {
    const current = sampleCard({ createdAt: "2026-12-24T00:00:00.000Z" });
    const compliance = sampleCard({
      kind: "compliance",
      category: "dnc",
      shortLabel: "DNC - End Call",
      badge: "red",
      complianceAction: "log-dnc",
      playbookId: "obj-dnc",
    });
    const generic = sampleCard({
      playbookId: undefined,
      kind: "stage",
      category: "discovery",
      shortLabel: "Keep Listening",
    });
    const now = Date.parse(current.createdAt) + 500;
    expect(shouldReplaceCoachingCard(current, compliance, { source: "live-audio", now })).toBe(true);
    expect(shouldReplaceCoachingCard(current, generic, { source: "manual", now })).toBe(true);
    expect(shouldReplaceCoachingCard(current, generic, { source: "live-audio", pinned: true, now })).toBe(false);
    expect(shouldReplaceCoachingCard(current, compliance, { source: "live-audio", pinned: true, now })).toBe(true);
  });
});

describe("SessionHub live-audio card hold", () => {
  it("keeps a specific objection on screen for 10s instead of replacing it with a generic card", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T03:00:00.000Z"));
    const store = await loadedStore();
    const hub = new SessionHub(store);
    const sessionId = await startLiveSession(hub);

    const first = cards(await utter(hub, sessionId, "I have an agent"));
    expect(first).toHaveLength(1);
    expect(withLivePrompt(evaluateUtterance("I have an agent", SEED_PLAYBOOKS, { sessionId, noCount: 0 }).card).shortLabel).toBe(
      "Agent Objection",
    );

    const held = cards(await utter(hub, sessionId, "The kids are still in school here."));
    expect(held).toHaveLength(0);

    const stored = await loadSession(sessionId);
    expect(stored?.latestCard?.shortLabel).toBe("Agent Objection");

    vi.setSystemTime(new Date("2026-12-24T03:00:10.000Z"));
    const released = cards(await utter(hub, sessionId, "The kids are still in school here."));
    expect(released).toHaveLength(1);
    expect(released[0]?.shortLabel).toBe("Keep Listening");
  });

  it("holds a generic Keep Listening card for 8s, then upgrades immediately when a specific objection arrives", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T03:00:00.000Z"));
    const store = await loadedStore();
    const hub = new SessionHub(store);
    const sessionId = await startLiveSession(hub);

    const first = cards(await utter(hub, sessionId, "The kids are still in school here."));
    expect(first[0]?.shortLabel).toBe("Keep Listening");

    const held = cards(await utter(hub, sessionId, "We might stay another year."));
    expect(held).toHaveLength(0);

    const upgraded = cards(await utter(hub, sessionId, "I have an agent"));
    expect(upgraded).toHaveLength(1);
    expect(upgraded[0]?.shortLabel).toBe("Agent Objection");
  });

  it("lets a later generic card replace Keep Listening after 8 seconds", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T03:00:00.000Z"));
    const store = await loadedStore();
    const hub = new SessionHub(store);
    const sessionId = await startLiveSession(hub);

    expect(cards(await utter(hub, sessionId, "The kids are still in school here."))[0]?.shortLabel).toBe("Keep Listening");
    vi.setSystemTime(new Date("2026-12-24T03:00:08.000Z"));
    const next = cards(await utter(hub, sessionId, "We might stay another year."));
    expect(next).toHaveLength(1);
    expect(next[0]?.shortLabel).toBe("Keep Listening");
    expect(next[0]?.utterance).toBe("We might stay another year.");
  });

  it("shows compliance cards immediately during a hold", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T03:00:00.000Z"));
    const store = await loadedStore();
    const hub = new SessionHub(store);
    const sessionId = await startLiveSession(hub);

    expect(cards(await utter(hub, sessionId, "I have an agent"))).toHaveLength(1);
    const compliance = cards(await utter(hub, sessionId, "Take me off your list"));
    expect(compliance).toHaveLength(1);
    expect(compliance[0]?.category).toBe("dnc");
  });

  it("updates immediately for manual typed input during a hold", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T03:00:00.000Z"));
    const store = await loadedStore();
    const hub = new SessionHub(store);
    const sessionId = await startLiveSession(hub);

    expect(cards(await utter(hub, sessionId, "I have an agent"))).toHaveLength(1);
    const manual = cards(await utter(hub, sessionId, "The kids are still in school here.", "manual"));
    expect(manual).toHaveLength(1);
    expect(manual[0]?.shortLabel).toBe("Keep Listening");
  });

  it("uses the persisted latestCard timestamp across hub instances", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T03:00:00.000Z"));
    const store = await loadedStore();
    const hubA = new SessionHub(store);
    const hubB = new SessionHub(store);
    const sessionId = await startLiveSession(hubA);

    expect(cards(await utter(hubA, sessionId, "I have an agent"))).toHaveLength(1);
    const stored = await loadSession(sessionId);
    expect(stored?.latestCard?.createdAt).toBeTruthy();

    const held = cards(await utter(hubB, sessionId, "The kids are still in school here."));
    expect(held).toHaveLength(0);

    if (stored?.latestCard) {
      stored.latestCard = { ...stored.latestCard, createdAt: "2026-12-24T02:59:49.000Z" };
      await saveSession(stored);
    }
    const released = cards(await utter(hubB, sessionId, "The kids are still in school here."));
    expect(released).toHaveLength(1);
  });
});
