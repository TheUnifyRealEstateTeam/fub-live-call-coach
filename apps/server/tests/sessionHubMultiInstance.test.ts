import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ServerMessage } from "@unify/shared";
import { HttpCoach } from "../src/httpCoach.js";
import { createApp } from "../src/index.js";
import { PlaybookStore } from "../src/playbookStore.js";
import { SessionHub } from "../src/sessionHub.js";
import { deleteSession } from "../src/sessionStore.js";

const servers: Array<{ close: () => void }> = [];

afterEach(() => {
  while (servers.length) servers.pop()?.close();
});

async function loadedStore() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "unify-hub-"));
  const store = new PlaybookStore(path.join(dir, "playbooks.json"));
  await store.load();
  return store;
}

async function startLiveSession(hub: SessionHub): Promise<{ sessionId: string; events: ServerMessage[] }> {
  const events: ServerMessage[] = [];
  const sessionId = await hub.handle(
    {
      type: "session.start",
      clientType: "web-dashboard",
      mode: "live-mic",
      state: "NJ",
    },
    (payload) => events.push(payload),
  );
  if (!sessionId) throw new Error("session did not start");
  return { sessionId, events };
}

describe("SessionHub multi-instance consistency", () => {
  it("lets hub A see a coaching card persisted by hub B", async () => {
    const store = await loadedStore();
    const hubA = new SessionHub(store);
    const hubB = new SessionHub(store);

    const started = await startLiveSession(hubA);
    expect(await hubA.eventsFor(started.sessionId)).not.toBeNull();

    const ingested: ServerMessage[] = [];
    await hubB.handle(
      {
        type: "transcript.utterance",
        sessionId: started.sessionId,
        text: "Take me off your list",
        speaker: "lead",
        isFinal: true,
      },
      (payload) => ingested.push(payload),
    );
    expect(ingested.some((event) => event.type === "coaching.card")).toBe(true);

    const latest = await hubA.eventsFor(started.sessionId);
    expect(latest?.some((event) => event.type === "coaching.card")).toBe(true);

    const followUp: ServerMessage[] = [];
    await hubA.handle(
      {
        type: "transcript.utterance",
        sessionId: started.sessionId,
        text: "just looking around",
        speaker: "lead",
        isFinal: true,
      },
      (payload) => followUp.push(payload),
    );
    expect(followUp.some((event) => event.type === "coaching.card")).toBe(true);

    const afterFollowUp = await hubA.eventsFor(started.sessionId);
    expect(afterFollowUp?.filter((event) => event.type === "coaching.card").length).toBeGreaterThanOrEqual(2);
    expect(afterFollowUp?.some((event) => event.type === "transcript.line" && event.line.text === "Take me off your list")).toBe(
      true,
    );
  });

  it("falls back to the in-memory session when storage has no row", async () => {
    const store = await loadedStore();
    const hub = new SessionHub(store);
    const started = await startLiveSession(hub);
    await deleteSession(started.sessionId);

    const cached = await hub.eventsFor(started.sessionId);
    expect(cached).not.toBeNull();

    const ingested: ServerMessage[] = [];
    await hub.handle(
      {
        type: "transcript.utterance",
        sessionId: started.sessionId,
        text: "Take me off your list",
        speaker: "lead",
        isFinal: true,
      },
      (payload) => ingested.push(payload),
    );
    expect(ingested.some((event) => event.type === "coaching.card")).toBe(true);
  });

  it("returns coaching.card and error events from HTTP dispatch", async () => {
    const store = await loadedStore();
    const hub = new SessionHub(store);
    const coach = new HttpCoach(hub);
    const started = await coach.start({
      type: "session.start",
      clientType: "web-dashboard",
      mode: "live-mic",
      state: "NJ",
    });

    const coached = await coach.dispatch(started.sessionId, {
      type: "transcript.utterance",
      sessionId: started.sessionId,
      text: "Take me off your list",
      speaker: "lead",
      isFinal: true,
    });
    expect(coached.some((event) => event.type === "coaching.card")).toBe(true);

    const failed = await coach.dispatch(started.sessionId, {
      type: "transcript.utterance",
      sessionId: started.sessionId,
      text: "",
      speaker: "lead",
      isFinal: true,
    });
    expect(failed.some((event) => event.type === "error")).toBe(true);
  });

  it("serves fresh GET /events from the instance that started the session", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "unify-multi-http-"));
    const first = await createApp(new PlaybookStore(path.join(dir, "playbooks.json")));
    await new Promise<void>((resolve) => first.server.listen(0, "127.0.0.1", resolve));
    servers.push(first.server);
    const firstAddress = first.server.address();
    if (!firstAddress || typeof firstAddress === "string") throw new Error("no port");

    const started = await fetch(`http://127.0.0.1:${firstAddress.port}/api/coach/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "session.start",
        clientType: "web-dashboard",
        mode: "live-mic",
        state: "NJ",
      }),
    });
    const body = (await started.json()) as { sessionId: string };

    const second = await createApp(new PlaybookStore(path.join(dir, "playbooks.json")));
    await new Promise<void>((resolve) => second.server.listen(0, "127.0.0.1", resolve));
    servers.push(second.server);
    const secondAddress = second.server.address();
    if (!secondAddress || typeof secondAddress === "string") throw new Error("no port");

    const coached = await fetch(`http://127.0.0.1:${secondAddress.port}/api/coach/${body.sessionId}/message`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "transcript.utterance",
        sessionId: body.sessionId,
        text: "Take me off your list",
        speaker: "lead",
        isFinal: true,
      }),
    });
    expect(coached.ok).toBe(true);
    const posted = (await coached.json()) as { events: Array<{ type: string; card?: { category?: string } }> };
    expect(posted.events.some((event) => event.card?.category === "dnc")).toBe(true);

    const polled = await fetch(`http://127.0.0.1:${firstAddress.port}/api/coach/${body.sessionId}/events?after=0`);
    const payload = (await polled.json()) as { events: Array<{ type: string; card?: { category?: string } }> };
    expect(payload.events.some((event) => event.card?.category === "dnc")).toBe(true);
  });
});
