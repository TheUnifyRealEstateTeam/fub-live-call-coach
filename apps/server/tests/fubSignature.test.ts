import { createHmac } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fubContextCandidates, parseFubPanelSearch } from "@unify/shared";
import { createApp } from "../src/index.js";
import { readFubEmbedAuth, signFubContext, verifyFubSignature } from "../src/fubSignature.js";
import { PlaybookStore } from "../src/playbookStore.js";

const servers: Array<{ close: () => void }> = [];

afterEach(() => {
  while (servers.length) servers.pop()?.close();
  delete process.env.FUB_EMBEDDED_APP_SECRET;
  delete process.env.SESSION_SECRET;
  delete process.env.OPENAI_API_KEY;
  delete process.env.DEEPGRAM_API_KEY;
});

function contextWithBase64Symbols(): string {
  const context = Buffer.from([0xfb, 0xff]).toString("base64");
  if (!context.includes("+") || !context.includes("/") || !context.includes("=")) {
    throw new Error("Expected Base64 fixture to contain +, /, and =");
  }
  return context;
}

async function startServer() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "unify-fub-sig-"));
  const store = new PlaybookStore(path.join(dir, "playbooks.json"));
  const { server } = await createApp(store);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return address.port;
}

describe("Follow Up Boss embedded signature", () => {
  it("accepts the HMAC-SHA256 hex digest of the base64 context", () => {
    const secret = "embedded-secret";
    const context = Buffer.from(JSON.stringify({ example: true }), "utf8").toString("base64");
    const signature = createHmac("sha256", secret).update(context).digest("hex");
    expect(signFubContext(context, secret)).toBe(signature);
    expect(verifyFubSignature(context, signature, secret)).toBe(true);
    expect(verifyFubSignature(context, "00".repeat(32), secret)).toBe(false);
    expect(verifyFubSignature(context, signature, "other-secret")).toBe(false);
  });

  it("accepts Base64 context values after + / space mutation and percent-encoding", () => {
    const secret = "embedded-secret";
    const context = contextWithBase64Symbols();
    const signature = signFubContext(context, secret);
    expect(verifyFubSignature(context, signature, secret)).toBe(true);
    expect(verifyFubSignature(context.replace(/\+/g, " "), signature, secret)).toBe(true);
    expect(verifyFubSignature(encodeURIComponent(context), signature, secret)).toBe(true);
  });

  it("accepts URL-safe Base64 and unpadded context candidates", () => {
    const secret = "embedded-secret";
    const context = contextWithBase64Symbols();
    const signature = signFubContext(context, secret);
    const urlSafe = context.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    expect(fubContextCandidates(urlSafe)).toContain(context);
    expect(verifyFubSignature(urlSafe, signature, secret)).toBe(true);
    expect(verifyFubSignature(context.replace(/=+$/g, ""), signature, secret)).toBe(true);
  });

  it("reads raw context from the original URL before + becomes a space", () => {
    const context = contextWithBase64Symbols();
    const signature = "abc123";
    const parsed = readFubEmbedAuth({
      originalUrl: `/fub-panel?context=${context}&signature=${signature}&popout=1`,
      query: { context: context.replace(/\+/g, " "), signature },
    });
    expect(parsed.context).toBe(context);
    expect(parsed.signature).toBe(signature);
  });
});

describe("Follow Up Boss session unlock", () => {
  it("verifies Base64 context containing +, /, and = on /fub-panel and POST /api/fub/session", async () => {
    process.env.FUB_EMBEDDED_APP_SECRET = "embedded-secret\n";
    process.env.SESSION_SECRET = "session-secret";
    process.env.OPENAI_API_KEY = "sk-test";
    process.env.DEEPGRAM_API_KEY = "dg-test";
    const port = await startServer();
    const context = contextWithBase64Symbols();
    const signature = signFubContext(context, "embedded-secret");

    const encodedPanel = await fetch(
      `http://127.0.0.1:${port}/fub-panel?context=${encodeURIComponent(context)}&signature=${encodeURIComponent(signature)}&popout=1`,
    );
    expect(encodedPanel.ok).toBe(true);
    expect(encodedPanel.headers.get("set-cookie") ?? "").toContain("unify_session=");

    const rawPlusPanel = await fetch(
      `http://127.0.0.1:${port}/fub-panel?context=${context}&signature=${signature}&popout=1`,
    );
    expect(rawPlusPanel.ok).toBe(true);
    expect(rawPlusPanel.headers.get("set-cookie") ?? "").toContain("unify_session=");

    const spaced = await fetch(`http://127.0.0.1:${port}/api/fub/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ context: context.replace(/\+/g, " "), signature }),
    });
    expect(spaced.ok).toBe(true);

    const session = await fetch(`http://127.0.0.1:${port}/api/fub/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ context, signature }),
    });
    expect(session.ok).toBe(true);
    const data = (await session.json()) as { verified: boolean; token: string };
    expect(data.verified).toBe(true);

    const status = await fetch(`http://127.0.0.1:${port}/api/coach/status`, {
      headers: { "X-Unify-Session": data.token },
    });
    const payload = (await status.json()) as { aiRefinement?: boolean; transcription?: boolean; verified?: boolean };
    expect(payload.verified).toBe(true);
    expect(payload.aiRefinement).toBe(true);
    expect(payload.transcription).toBe(true);
  });
});

describe("Follow Up Boss person context", () => {
  it("reads firstName, lastName, and nested stage without [object Object]", () => {
    const context = Buffer.from(
      JSON.stringify({
        person: {
          id: 123,
          firstName: "Melissa",
          lastName: "Hartman",
          stage: { id: 2, name: "Lead" },
        },
      }),
      "utf8",
    ).toString("base64");
    const lead = parseFubPanelSearch(`?context=${encodeURIComponent(context)}&signature=abc`);
    expect(lead.name).toBe("Melissa Hartman");
    expect(lead.stage).toBe("Lead");
    expect(lead.stage).not.toContain("[object Object]");
    expect(lead.personId).toBe("123");
  });
});
