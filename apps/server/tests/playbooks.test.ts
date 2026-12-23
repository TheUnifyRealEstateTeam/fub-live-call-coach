import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PlaybookStore } from "../src/playbookStore.js";

const dirs: string[] = [];

afterEach(() => {
  dirs.length = 0;
});

describe("Playbook CRUD persistence", () => {
  it("seeds, updates, and reloads playbooks from JSON", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "unify-playbooks-"));
    dirs.push(dir);
    const file = path.join(dir, "playbooks.json");

    const store = new PlaybookStore(file);
    const seeded = await store.load();
    expect(seeded.length).toBeGreaterThan(15);
    expect(seeded.some((item) => item.category === "price")).toBe(true);
    expect(seeded.some((item) => item.category === "dnc")).toBe(true);

    const created = await store.create({
      name: "Custom callback",
      kind: "script",
      responses: ["I'll call you Thursday at 5:00 or Friday at 10:30."],
      triggers: ["call me later"],
    });
    expect(store.get(created.id)?.name).toBe("Custom callback");

    const updated = await store.update("obj-price", {
      followUpQuestion: "How did you arrive at that number?",
    });
    expect(updated?.followUpQuestion).toBe("How did you arrive at that number?");

    const reloaded = new PlaybookStore(file);
    await reloaded.load();
    expect(reloaded.get("obj-price")?.followUpQuestion).toBe("How did you arrive at that number?");
    expect(reloaded.get(created.id)?.name).toBe("Custom callback");

    const raw = JSON.parse(await readFile(file, "utf8")) as unknown[];
    expect(raw.length).toBe(reloaded.list().length);

    const removed = await reloaded.remove(created.id);
    expect(removed).toBe(true);
    expect(reloaded.get(created.id)).toBeUndefined();
  });
});
