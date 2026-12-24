import { sql } from "./db.js";

export async function takeRateLimit(key: string, limit: number): Promise<boolean> {
  const rows = await sql<{ count: number }>(
    `insert into rate_limits (key, count, reset_at)
     values ($1, 1, now() + interval '60 seconds')
     on conflict (key) do update set
       count = case when rate_limits.reset_at < now() then 1 else rate_limits.count + 1 end,
       reset_at = case when rate_limits.reset_at < now() then now() + interval '60 seconds' else rate_limits.reset_at end
     returning count`,
    [key],
  );
  return Number(rows[0]?.count ?? 1) <= limit;
}
