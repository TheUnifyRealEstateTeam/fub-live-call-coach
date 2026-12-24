import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/index.js";
import { transcribeWithDeepgram } from "../src/optionalAi.js";
import { PlaybookStore } from "../src/playbookStore.js";

const servers: Array<{ close: () => void }> = [];

afterEach(() => {
  while (servers.length) servers.pop()?.close();
  delete process.env.DEEPGRAM_API_KEY;
  delete process.env.TEAM_ADMIN_PASSWORD;
  delete process.env.SESSION_SECRET;
  vi.unstubAllGlobals();
});

async function startServer() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "unify-transcribe-"));
  const store = new PlaybookStore(path.join(dir, "playbooks.json"));
  const { server } = await createApp(store);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return address.port;
}

function stubDeepgram(handler: (url: string) => Response | Promise<Response>) {
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://api.deepgram.com")) return Promise.resolve(handler(url));
    return realFetch(input, init);
  });
}

describe("Deepgram transcription results", () => {
  it("returns an empty transcript when Deepgram succeeds with no words", async () => {
    process.env.DEEPGRAM_API_KEY = "dg-test";
    stubDeepgram(
      () =>
        new Response(JSON.stringify({ results: { channels: [{ alternatives: [{ transcript: "  " }] }] } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    await expect(transcribeWithDeepgram(Buffer.from("wav"), "audio/wav")).resolves.toEqual({ ok: true, text: "" });
  });

  it("returns a failure when Deepgram responds with an error status", async () => {
    process.env.DEEPGRAM_API_KEY = "dg-test";
    const warnings: unknown[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    stubDeepgram(() => new Response("nope", { status: 401 }));
    await expect(transcribeWithDeepgram(Buffer.from("wav"), "audio/wav")).resolves.toEqual({ ok: false });
    console.warn = warn;
    const diagnostic = JSON.stringify(warnings);
    expect(diagnostic).toContain("Deepgram transcribe failed");
    expect(diagnostic).toContain("401");
    expect(diagnostic).not.toContain("dg-test");
  });

  it("returns 200 with empty text for a silent successful clip and 502 only on Deepgram failure", async () => {
    process.env.DEEPGRAM_API_KEY = "dg-test";
    process.env.TEAM_ADMIN_PASSWORD = "unify-admin";
    process.env.SESSION_SECRET = "session-secret";
    let deepgramStatus = 200;
    stubDeepgram(() => {
      if (deepgramStatus !== 200) return new Response("upstream", { status: deepgramStatus });
      return new Response(JSON.stringify({ results: { channels: [{ alternatives: [{ transcript: "" }] }] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const port = await startServer();
    const login = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "unify-admin" }),
    });
    const auth = (await login.json()) as { token: string };

    const empty = await fetch(`http://127.0.0.1:${port}/api/coach/transcribe`, {
      method: "POST",
      headers: { "Content-Type": "audio/wav", "X-Unify-Session": auth.token },
      body: Buffer.from("wav-bytes"),
    });
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ text: "" });

    deepgramStatus = 503;
    const failed = await fetch(`http://127.0.0.1:${port}/api/coach/transcribe`, {
      method: "POST",
      headers: { "Content-Type": "audio/wav", "X-Unify-Session": auth.token },
      body: Buffer.from("wav-bytes"),
    });
    expect(failed.status).toBe(502);
    expect(await failed.json()).toEqual({ error: "Could not transcribe that audio." });
  });
});
