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
  const dir = await mkdtemp(path.join(os.tmpdir(), "unify-safety-"));
  const store = new PlaybookStore(path.join(dir, "playbooks.json"));
  const { server } = await createApp(store);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  servers.push(server);
  return address.port;
}

describe("request safety", () => {
  it("rejects a playbook save with the wrong field types and keeps the server up", async () => {
    const port = await startServer();
    const bad = await fetch(`http://127.0.0.1:${port}/api/playbooks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: 12, kind: "objection", triggers: "nope" }),
    });
    expect(bad.status).toBe(400);

    const health = await fetch(`http://127.0.0.1:${port}/health`);
    expect(health.ok).toBe(true);
  });

  it("does not return Follow Up Boss person records", async () => {
    const port = await startServer();
    const response = await fetch(`http://127.0.0.1:${port}/api/fub/people/123`);
    expect(response.status).toBe(404);
    const body = (await response.json()) as { person?: unknown };
    expect(body.person).toBeUndefined();
  });

  it("requires sign-in before a playbook can be changed", async () => {
    const previous = process.env.CURSOR_APP_ID;
    process.env.CURSOR_APP_ID = "test-app";
    try {
      const port = await startServer();
      const response = await fetch(`http://127.0.0.1:${port}/api/playbooks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Locked", kind: "script" }),
      });
      expect(response.status).toBe(401);
    } finally {
      if (previous == null) delete process.env.CURSOR_APP_ID;
      else process.env.CURSOR_APP_ID = previous;
    }
  });

  it("survives a malformed websocket message", async () => {
    const port = await startServer();
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise((resolve) => socket.on("open", resolve));
    const reply = await new Promise<string>((resolve) => {
      socket.on("message", (data) => resolve(String(data)));
      socket.send("{not json");
    });
    expect(reply).toContain("Malformed JSON");
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    expect(health.ok).toBe(true);
    socket.close();
  });
});
