import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/index.js";
import { PlaybookStore } from "../src/playbookStore.js";

const servers: Array<{ close: () => void }> = [];

afterEach(() => {
  while (servers.length) servers.pop()?.close();
});

describe("persisted coaching sessions", () => {
  it("continues a session after the in-memory hub is gone", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "unify-session-"));
    const store = new PlaybookStore(path.join(dir, "playbooks.json"));
    const first = await createApp(store);
    await new Promise<void>((resolve) => first.server.listen(0, "127.0.0.1", resolve));
    servers.push(first.server);
    const address = first.server.address();
    if (!address || typeof address === "string") throw new Error("no port");

    const started = await fetch(`http://127.0.0.1:${address.port}/api/coach/start`, {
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
    first.server.close();
    servers.pop();

    const second = await createApp(new PlaybookStore(path.join(dir, "playbooks.json")));
    await new Promise<void>((resolve) => second.server.listen(0, "127.0.0.1", resolve));
    servers.push(second.server);
    const nextAddress = second.server.address();
    if (!nextAddress || typeof nextAddress === "string") throw new Error("no port");

    const coached = await fetch(`http://127.0.0.1:${nextAddress.port}/api/coach/${body.sessionId}/message`, {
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
    const payload = (await coached.json()) as { events: Array<{ type: string; card?: { category?: string } }> };
    expect(payload.events.some((event) => event.card?.category === "dnc")).toBe(true);
  });
});
