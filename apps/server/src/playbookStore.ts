import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Playbook } from "@unify/shared";
import { sql } from "./db.js";
import { sanitizePlaybook } from "./guardrails.js";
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
          this.playbooks = parsed.map(sanitizePlaybook);
          return this.list();
        }
      } catch {
        // Seed on first run or unreadable store.
      }
      this.playbooks = SEED_PLAYBOOKS.map(sanitizePlaybook);
      await this.persist();
      return this.list();
    }

    const rows = await sql<{ payload: Playbook }>("select payload from playbooks");
    if (rows.length > 0) {
      this.playbooks = rows.map((row) => sanitizePlaybook(row.payload));
      return this.list();
    }
    this.playbooks = SEED_PLAYBOOKS.map(sanitizePlaybook);
    await this.persist();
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
    this.playbooks.push(playbook);
    await this.persist();
    return playbook;
  }

  async update(id: string, patch: Partial<Playbook>): Promise<Playbook | undefined> {
    const index = this.playbooks.findIndex((item) => item.id === id);
    if (index < 0) return undefined;
    const next = sanitizePlaybook({
      ...this.playbooks[index],
      ...patch,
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

    await sql("delete from playbooks");
    for (const playbook of this.playbooks) {
      await sql("insert into playbooks (id, payload, updated_at) values ($1, $2::jsonb, now())", [
        playbook.id,
        JSON.stringify(playbook),
      ]);
    }
  }
}
