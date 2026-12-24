import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/index.js";
import { PlaybookStore } from "../src/playbookStore.js";
import { signFubContext } from "../src/fubSignature.js";

const servers: Array<{ close: () => void }> = [];

afterEach(() => {
  while (servers.length) servers.pop()?.close();
  delete process.env.TEAM_ADMIN_PASSWORD;
  delete process.env.SESSION_SECRET;
  delete process.env.FUB_EMBEDDED_APP_SECRET;
  delete process.env.OPENAI_API_KEY;
  vi.unstubAllGlobals();
});

async function startServer() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "unify-admin-"));
  const store = new PlaybookStore(path.join(dir, "playbooks.json"));
  const { server } = await createApp(store);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return address.port;
}

describe("team admin and paid AI gates", () => {
  it("lets a team admin sign in and save a playbook", async () => {
    process.env.TEAM_ADMIN_PASSWORD = "unify-admin";
    process.env.SESSION_SECRET = "session-secret";
    const port = await startServer();
    const before = await fetch(`http://127.0.0.1:${port}/api/admin/session`).then((response) => response.json()) as {
      admin?: boolean;
    };
    const denied = await fetch(`http://127.0.0.1:${port}/api/playbooks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Admin line", kind: "script", responses: ["I can call Thursday at 5:00."] }),
    });
    if (!before.admin) expect(denied.status).toBe(401);

    const login = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "unify-admin" }),
    });
    expect(login.ok).toBe(true);
    const loginBody = (await login.json()) as { ok?: boolean; token?: string };
    expect(loginBody.ok).toBe(true);
    expect(loginBody.token?.includes(".")).toBe(true);
    const cookie = login.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("unify_session=");
    expect(cookie.toLowerCase()).toContain("httponly");

    const status = await fetch(`http://127.0.0.1:${port}/api/coach/status`, {
      headers: { "X-Unify-Session": loginBody.token ?? "" },
    });
    const payload = (await status.json()) as { verified?: boolean };
    expect(payload.verified).toBe(true);

    const saved = await fetch(`http://127.0.0.1:${port}/api/playbooks`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie },
      body: JSON.stringify({ name: "Admin line", kind: "script", responses: ["I can call Thursday at 5:00."] }),
    });
    expect(saved.status).toBe(201);
  });

  it("keeps public coaching on saved scripts even when an AI key is present", async () => {
    process.env.OPENAI_API_KEY = "sk-test";
    process.env.FUB_EMBEDDED_APP_SECRET = "embedded-secret";
    const fetchMock = vi.fn();
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("https://api.openai.com") || url.startsWith("https://api.anthropic.com")) {
        fetchMock(url);
        return Promise.resolve(new Response("{}", { status: 500 }));
      }
      return realFetch(input, init);
    });
    const port = await startServer();
    const started = await fetch(`http://127.0.0.1:${port}/api/coach/start`, {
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
    const coached = await fetch(`http://127.0.0.1:${port}/api/coach/${body.sessionId}/message`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "transcript.utterance",
        sessionId: body.sessionId,
        text: "We already signed with another agent",
        speaker: "lead",
        isFinal: true,
      }),
    });
    const payload = (await coached.json()) as { events: Array<{ type: string; card?: { sayLine?: string; category?: string } }> };
    const card = payload.events.find((event) => event.type === "coaching.card")?.card;
    expect(card?.category).toBe("representation");
    expect(card?.sayLine).toBe("Understood. I respect that, and I'll let you go.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refines a verified Follow Up Boss session when an AI key is present", async () => {
    process.env.OPENAI_API_KEY = "sk-test";
    process.env.FUB_EMBEDDED_APP_SECRET = "embedded-secret";
    process.env.SESSION_SECRET = "session-secret";
    const fetchMock = vi.fn();
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("https://api.openai.com")) {
        fetchMock(url);
        return Promise.resolve(
          new Response(JSON.stringify({ choices: [{ message: { content: "Totally fair. What are you waiting on?" } }] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return realFetch(input, init);
    });
    const port = await startServer();
    const context = Buffer.from(JSON.stringify({ person: { id: 1, firstName: "Pat", lastName: "Lee" } }), "utf8").toString(
      "base64",
    );
    const session = await fetch(`http://127.0.0.1:${port}/api/fub/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ context, signature: signFubContext(context, "embedded-secret") }),
    });
    const auth = (await session.json()) as { token: string };
    const started = await fetch(`http://127.0.0.1:${port}/api/coach/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Unify-Session": auth.token },
      body: JSON.stringify({
        type: "session.start",
        clientType: "web-dashboard",
        mode: "live-mic",
        state: "NJ",
      }),
    });
    const body = (await started.json()) as { sessionId: string };
    const coached = await fetch(`http://127.0.0.1:${port}/api/coach/${body.sessionId}/message`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Unify-Session": auth.token },
      body: JSON.stringify({
        type: "transcript.utterance",
        sessionId: body.sessionId,
        text: "didn't want to sell now",
        speaker: "lead",
        isFinal: true,
      }),
    });
    const payload = (await coached.json()) as {
      events: Array<{ type: string; card?: { sayLine?: string; category?: string } }>;
    };
    const card = payload.events.find((event) => event.type === "coaching.card")?.card;
    expect(card?.category).toBe("timing");
    expect(card?.sayLine).toBe("Totally fair. What are you waiting on?");
    expect(fetchMock).toHaveBeenCalled();
  });

  it("issues a Follow Up Boss session only for a valid signature", async () => {
    process.env.FUB_EMBEDDED_APP_SECRET = "embedded-secret";
    process.env.SESSION_SECRET = "session-secret";
    const port = await startServer();
    const context = Buffer.from(JSON.stringify({ context: "person" }), "utf8").toString("base64");
    const warnings: unknown[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    const bad = await fetch(`http://127.0.0.1:${port}/api/fub/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ context, signature: "nope" }),
    });
    console.warn = warn;
    expect(bad.status).toBe(401);
    const diagnostic = JSON.stringify(warnings);
    expect(diagnostic).toContain("FUB signature verification failed");
    expect(diagnostic).toContain("contextLen");
    expect(diagnostic).toContain("secretLen");
    expect(diagnostic).not.toContain("embedded-secret");
    expect(diagnostic).not.toContain(context);
    expect(diagnostic).not.toContain("nope");

    const good = await fetch(`http://127.0.0.1:${port}/api/fub/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ context, signature: signFubContext(context, "embedded-secret") }),
    });
    expect(good.ok).toBe(true);
    const data = (await good.json()) as { verified: boolean; token: string };
    expect(data.verified).toBe(true);
    expect(data.token.includes(".")).toBe(true);
  });
});
