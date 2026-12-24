import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { evaluateUtterance } from "../src/coaching.js";
import { ensureSchema, sql } from "../src/db.js";
import { insertMissingSeedPlaybooks } from "../src/seedMerge.js";
import { CORE_SEED_PLAYBOOKS, SEED_PLAYBOOKS } from "../src/seedPlaybooks.js";
import { PlaybookStore } from "../src/playbookStore.js";
import { HELP_SITE_PLAYBOOKS } from "../src/helpSitePlaybooks.js";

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
    expect(seeded.length).toBe(62);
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

  it("adds missing seed playbooks to a JSON store that already has the original 27", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "unify-playbooks-merge-"));
    dirs.push(dir);
    const file = path.join(dir, "playbooks.json");
    const edited = CORE_SEED_PLAYBOOKS.map((item) =>
      item.id === "obj-price" ? { ...item, followUpQuestion: "Keep this admin edit?" } : item,
    );
    await writeFile(file, JSON.stringify(edited, null, 2), "utf8");

    const store = new PlaybookStore(file);
    const loaded = await store.load();
    expect(CORE_SEED_PLAYBOOKS).toHaveLength(27);
    expect(HELP_SITE_PLAYBOOKS).toHaveLength(35);
    expect(SEED_PLAYBOOKS).toHaveLength(62);
    expect(loaded).toHaveLength(62);
    expect(store.get("obj-price")?.followUpQuestion).toBe("Keep this admin edit?");
    expect(store.get("fw-lpmama")?.name).toContain("LPMAMA");
    expect(store.get("obj-zestimate")?.id).toBe("obj-zestimate");
  });
});

describe("idempotent seed merge against Postgres", () => {
  it("inserts the 35 missing playbooks without changing existing rows", async () => {
    await ensureSchema();
    await sql("delete from playbooks");
    for (const playbook of CORE_SEED_PLAYBOOKS) {
      const payload =
        playbook.id === "obj-agent"
          ? { ...playbook, followUpQuestion: "Admin kept this representation check." }
          : playbook;
      await sql(`insert into playbooks (id, payload, updated_at) values ($1, $2::jsonb, now())`, [
        playbook.id,
        JSON.stringify(payload),
      ]);
    }

    const before = await sql<{ id: string; payload: { followUpQuestion?: string; name?: string } }>(
      "select id, payload from playbooks order by id",
    );
    expect(before).toHaveLength(27);

    const inserted = await insertMissingSeedPlaybooks();
    expect(inserted).toBe(35);

    const store = new PlaybookStore();
    const loaded = await store.load();
    expect(loaded).toHaveLength(62);
    expect(store.get("obj-agent")?.followUpQuestion).toBe("Admin kept this representation check.");
    expect(store.get("obj-price")?.name).toBe(CORE_SEED_PLAYBOOKS.find((item) => item.id === "obj-price")?.name);

    const again = await insertMissingSeedPlaybooks();
    expect(again).toBe(0);
    const after = await sql<{ id: string }>("select id from playbooks");
    expect(after).toHaveLength(62);
  });
});

describe("seed trigger matching", () => {
  it("keeps original triggers on the original playbooks", () => {
    const cases: Array<[string, string]> = [
      ["I'm not looking to give it away, okay?", "obj-price"],
      ["I need to talk to my wife first", "obj-spouse"],
      ["I have an agent already", "obj-agent"],
      ["Our last agent sucked and it didn't sell", "obj-expired"],
      ["We're selling it ourselves", "obj-fsbo"],
      ["I'm not in any big hurry", "obj-timing"],
      ["Who's calling?", "obj-gatekeeper"],
      ["I just want a cash offer, send me over an offer", "obj-other"],
      ["I can't maintain it and it needs work", "obj-repairs"],
    ];
    for (const [utterance, playbookId] of cases) {
      const { card } = evaluateUtterance(utterance, SEED_PLAYBOOKS, { sessionId: "s1", noCount: 0 });
      expect(card.playbookId).toBe(playbookId);
    }
  });

  it("matches each new playbook from its own triggers", () => {
    for (const playbook of HELP_SITE_PLAYBOOKS) {
      const trigger = playbook.triggers[0];
      expect(trigger).toBeTruthy();
      const { card } = evaluateUtterance(trigger, SEED_PLAYBOOKS, { sessionId: "s1", noCount: 0 });
      expect(card.playbookId, `${playbook.id} trigger "${trigger}"`).toBe(playbook.id);
    }
  });
});
