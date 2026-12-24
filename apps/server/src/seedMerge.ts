import type { Playbook } from "@unify/shared";
import { sql } from "./db.js";
import { sanitizePlaybook } from "./guardrails.js";
import { SEED_PLAYBOOKS } from "./seedPlaybooks.js";

/** Insert any built-in seed playbooks that are not already in the table. Never updates existing rows. */
export async function insertMissingSeedPlaybooks(): Promise<number> {
  let inserted = 0;
  for (const playbook of SEED_PLAYBOOKS) {
    const rows = await sql<{ id: string }>(
      `insert into playbooks (id, payload, updated_at) values ($1, $2::jsonb, now())
       on conflict (id) do nothing
       returning id`,
      [playbook.id, JSON.stringify(sanitizePlaybook(playbook))],
    );
    if (rows.length > 0) inserted += 1;
  }
  return inserted;
}

export function mergeMissingSeedPlaybooks(existing: Playbook[]): Playbook[] {
  const seen = new Set(existing.map((item) => item.id));
  const missing = SEED_PLAYBOOKS.filter((item) => !seen.has(item.id)).map(sanitizePlaybook);
  return missing.length === 0 ? existing : [...existing, ...missing];
}
