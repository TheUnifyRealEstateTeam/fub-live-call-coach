import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const url = process.env.DATABASE_URL?.trim() ?? "";
const files = (await readdir(path.join(root, "migrations")).catch(() => []))
  .filter((f) => f.endsWith(".sql"))
  .sort();

if (url === "" || files.length === 0) {
  console.log("migrate: nothing to do");
  process.exit(0);
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL_UNPOOLED?.trim() || url });
await client.connect();
try {
  await client.query("set lock_timeout = '60s'");
  await client.query("select pg_advisory_lock(7272741)");
  await client.query(
    "create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())",
  );
  const done = new Set((await client.query("select name from schema_migrations")).rows.map((r) => r.name));
  for (const file of files.filter((f) => !done.has(f))) {
    await client.query("begin");
    try {
      await client.query(await readFile(path.join(root, "migrations", file), "utf8"));
      await client.query("insert into schema_migrations (name) values ($1)", [file]);
      await client.query("commit");
      console.log(`migrate: applied ${file}`);
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  }
  await insertMissingSeedPlaybooks(client);
} finally {
  await client.end();
}

async function insertMissingSeedPlaybooks(client) {
  const distSeeds = path.join(root, "apps/server/dist/seedPlaybooks.js");
  const distGuard = path.join(root, "apps/server/dist/guardrails.js");
  let seeds;
  let sanitizePlaybook = (playbook) => playbook;
  try {
    seeds = (await import(pathToFileURL(distSeeds).href)).SEED_PLAYBOOKS;
    sanitizePlaybook = (await import(pathToFileURL(distGuard).href)).sanitizePlaybook ?? sanitizePlaybook;
  } catch {
    console.log("migrate: seed playbooks are not built yet");
    return;
  }
  if (!Array.isArray(seeds) || seeds.length === 0) return;
  let inserted = 0;
  for (const playbook of seeds) {
    const result = await client.query(
      `insert into playbooks (id, payload, updated_at) values ($1, $2::jsonb, now())
       on conflict (id) do nothing`,
      [playbook.id, JSON.stringify(sanitizePlaybook(playbook))],
    );
    inserted += result.rowCount ?? 0;
  }
  if (inserted > 0) console.log(`migrate: inserted ${inserted} missing seed playbooks`);
}
