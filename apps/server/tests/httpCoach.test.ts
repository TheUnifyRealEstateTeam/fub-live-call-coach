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

async function startServer() {
  process.env.DEMO_TICK_MS = "20";
  const dir = await mkdtemp(path.join(os.tmpdir(), "unify-http-"));
  const store = new PlaybookStore(path.join(dir, "playbooks.json"));
  const { server } = await createApp(store);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  servers.push(server);
  return address.port;
}

describe("HTTP coaching fallback", () => {
  it("starts a demo call and returns transcript events without a websocket", async () => {
    const port = await startServer();
    const started = await fetch(`http://127.0.0.1:${port}/api/coach/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "session.start",
        clientType: "web-dashboard",
        mode: "demo",
        state: "NJ",
        demoId: "nj-price-callback",
        contactName: "Robert Hale",
      }),
    });
    expect(started.ok).toBe(true);
    const body = (await started.json()) as { sessionId: string };
    await fetch(`http://127.0.0.1:${port}/api/coach/${body.sessionId}/message`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "demo.control", sessionId: body.sessionId, action: "play" }),
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
    const events = await fetch(`http://127.0.0.1:${port}/api/coach/${body.sessionId}/events?after=0`);
    const payload = (await events.json()) as { events: Array<{ type: string; line?: { text: string }; card?: { category: string } }> };
    expect(payload.events.some((event) => event.type === "transcript.line")).toBe(true);
    expect(payload.events.some((event) => event.card?.category === "price" || event.card?.category === "gatekeeper")).toBe(true);
  });
});
