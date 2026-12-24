import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Playbook } from "@unify/shared";
import { sql } from "./db.js";
import { sanitizePlaybook } from "./guardrails.js";
import { insertMissingSeedPlaybooks, mergeMissingSeedPlaybooks } from "./seedMerge.js";
import { SEED_PLAYBOOKS } from "./seedPlaybooks.js";

export class PlaybookStore {
  private playbooks: Playbook[] = [];

  constructor(private readonly filePath?: string) {}

  async load(): Promise<Playbook[]> {
    if (this.filePath) {
      try {
        const raw = await readFile(this.filePath, "utf8");
        const parsed = JSON.parse(raw) as Playbook[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          const existing = parsed.map(sanitizePlaybook);
          this.playbooks = mergeMissingSeedPlaybooks(existing);
          if (this.playbooks.length !== existing.length) await this.persist();
          return this.list();
        }
      } catch {
        // Seed on first run or unreadable store.
      }
      this.playbooks = SEED_PLAYBOOKS.map(sanitizePlaybook);
      await this.persist();
      return this.list();
    }

    await insertMissingSeedPlaybooks();
    const rows = await sql<{ payload: Playbook }>("select payload from playbooks");
    this.playbooks = rows.map((row) => sanitizePlaybook(row.payload));
    return this.list();
  }

  list(): Playbook[] {
    return [...this.playbooks].sort((a, b) => a.name.localeCompare(b.name));
  }

  get(id: string): Playbook | undefined {
    return this.playbooks.find((item) => item.id === id);
  }

  async create(input: Partial<Playbook> & Pick<Playbook, "name" | "kind">): Promise<Playbook> {
    const playbook = sanitizePlaybook({
      id: input.id || `pb-${Date.now()}`,
      kind: input.kind,
      name: input.name,
      category: input.category || "custom",
      frameworkName: input.frameworkName || input.name,
      frameworkStep: input.frameworkStep || "Custom",
      triggers: input.triggers ?? [],
      responses: input.responses ?? [],
      followUpQuestion: input.followUpQuestion || "",
      tonalityCue: input.tonalityCue || "",
      complianceNote: input.complianceNote,
      steps: input.steps,
      body: input.body,
      priority: input.priority ?? 50,
      enabled: input.enabled ?? true,
      updatedAt: new Date().toISOString(),
    });
    if (this.playbooks.some((item) => item.id === playbook.id)) {
      throw new Error("duplicate_playbook_id");
    }
    if (this.playbooks.length >= 200) {
      throw new Error("playbook_limit");
    }
    this.playbooks.push(playbook);
    await this.persist();
    return playbook;
  }

  async update(id: string, patch: Partial<Playbook>): Promise<Playbook | undefined> {
    const index = this.playbooks.findIndex((item) => item.id === id);
    if (index < 0) return undefined;
    const current = this.playbooks[index];
    const next = sanitizePlaybook({
      ...current,
      ...patch,
      name: patch.name || current.name,
      kind: patch.kind || current.kind,
      id,
      updatedAt: new Date().toISOString(),
    });
    this.playbooks[index] = next;
    await this.persist();
    return next;
  }

  async remove(id: string): Promise<boolean> {
    const before = this.playbooks.length;
    this.playbooks = this.playbooks.filter((item) => item.id !== id);
    if (this.playbooks.length === before) return false;
    await this.persist();
    return true;
  }

  async persist(): Promise<void> {
    if (this.filePath) {
      await mkdir(path.dirname(this.filePath), { recursive: true });
      await writeFile(this.filePath, JSON.stringify(this.playbooks, null, 2), "utf8");
      return;
    }

    const ids = this.playbooks.map((playbook) => playbook.id);
    for (const playbook of this.playbooks) {
      await sql(
        `insert into playbooks (id, payload, updated_at) values ($1, $2::jsonb, now())
         on conflict (id) do update set payload = excluded.payload, updated_at = now()`,
        [playbook.id, JSON.stringify(playbook)],
      );
    }
    if (ids.length === 0) {
      await sql("delete from playbooks");
      return;
    }
    await sql(`delete from playbooks where id <> all($1::text[])`, [ids]);
  }
}
