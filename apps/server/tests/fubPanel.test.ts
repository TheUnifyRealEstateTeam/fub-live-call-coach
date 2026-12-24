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

describe("Follow Up Boss panel page", () => {
  it("includes the embedded app script and allows Follow Up Boss to frame it", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "unify-fub-"));
    const store = new PlaybookStore(path.join(dir, "playbooks.json"));
    const { server } = await createApp(store);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    servers.push(server);
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");

    const response = await fetch(`http://127.0.0.1:${address.port}/fub-panel`);
    const html = await response.text();
    const csp = response.headers.get("content-security-policy") ?? "";

    expect(response.ok).toBe(true);
    expect(html).toContain('src="https://eia.followupboss.com/embeddedApps-v1.0.0.js"');
    expect(csp).toContain("script-src 'self' https://eia.followupboss.com");
    expect(csp).toContain("frame-ancestors 'self' https://*.followupboss.com https://app.followupboss.com");
    expect(response.headers.get("x-frame-options")).toBeNull();

    const status = await fetch(`http://127.0.0.1:${address.port}/api/coach/status`);
    expect(status.ok).toBe(true);
    const payload = (await status.json()) as Record<string, unknown>;
    expect(payload.mode).toBe("saved-scripts");
    expect(payload.aiRefinement).toBe(false);
    expect(JSON.stringify(payload).toLowerCase()).not.toContain("api_key");
    expect(JSON.stringify(payload).toLowerCase()).not.toContain("secret");
  });
});
