import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createApp } from "../src/index.js";
import { PlaybookStore } from "../src/playbookStore.js";

const servers: Array<{ close: () => void }> = [];

afterEach(() => {
  while (servers.length) servers.pop()?.close();
});

async function startServer() {
  process.env.DEMO_TICK_MS = "20";
  const dir = await mkdtemp(path.join(os.tmpdir(), "unify-ws-"));
  const store = new PlaybookStore(path.join(dir, "playbooks.json"));
  const { server } = await createApp(store);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  servers.push(server);
  return address.port;
}

function waitFor(socket: WebSocket, predicate: (msg: any) => boolean, timeout = 4000): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout waiting for ws message")), timeout);
    const onMessage = (data: WebSocket.RawData) => {
      const msg = JSON.parse(String(data));
      if (predicate(msg)) {
        clearTimeout(timer);
        socket.off("message", onMessage);
        resolve(msg);
      }
    };
    socket.on("message", onMessage);
  });
}

describe("WebSocket Demo Mode streaming", () => {
  it("streams NJ demo utterances and coaching cards", async () => {
    const port = await startServer();
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise((resolve) => socket.on("open", resolve));

    socket.send(JSON.stringify({ type: "hello", clientType: "web-dashboard" }));
    await waitFor(socket, (msg) => msg.type === "hello.ok");

    socket.send(
      JSON.stringify({
        type: "session.start",
        clientType: "web-dashboard",
        mode: "demo",
        state: "NJ",
        demoId: "nj-price-callback",
      }),
    );
    const started = await waitFor(socket, (msg) => msg.type === "session.started");
    expect(started.consent.regime).toBe("one-party");

    const cards: any[] = [];
    socket.on("message", (data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === "coaching.card") cards.push(msg.card);
    });

    socket.send(JSON.stringify({ type: "demo.control", sessionId: started.sessionId, action: "play" }));
    await waitFor(socket, (msg) => msg.type === "demo.status" && msg.status === "completed", 6000);

    expect(cards.length).toBeGreaterThan(3);
    expect(cards.some((card) => card.category === "price")).toBe(true);
    socket.close();
  });

  it("blocks PA demo capture until consent is acknowledged", async () => {
    const port = await startServer();
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise((resolve) => socket.on("open", resolve));
    socket.send(
      JSON.stringify({
        type: "session.start",
        clientType: "chrome-extension",
        mode: "demo",
        state: "PA",
        demoId: "pa-home-value",
      }),
    );
    const started = await waitFor(socket, (msg) => msg.type === "session.started");
    expect(started.consent.bannerRequired).toBe(true);

    socket.send(JSON.stringify({ type: "demo.control", sessionId: started.sessionId, action: "play" }));
    const blocked = await waitFor(socket, (msg) => msg.type === "error");
    expect(blocked.code).toBe("pa_consent_required");

    socket.send(
      JSON.stringify({ type: "consent.acknowledge", sessionId: started.sessionId, state: "PA" }),
    );
    await waitFor(socket, (msg) => msg.type === "consent.status" && msg.acknowledged === true);
    socket.send(JSON.stringify({ type: "demo.control", sessionId: started.sessionId, action: "play" }));
    const line = await waitFor(socket, (msg) => msg.type === "transcript.line");
    expect(line.line.text.length).toBeGreaterThan(0);
    socket.close();
  });
});
