import type { ClientType, CoachingCard, DemoScenario, ServerMessage, SessionMode, UsState } from "@unify/shared";
import { sql } from "./db.js";
import { getDemoScenario } from "./demoScripts.js";

export interface StoredSession {
  id: string;
  clientType: ClientType;
  mode: SessionMode;
  state: UsState;
  contactName?: string;
  demoId?: string;
  demoIndex: number;
  demoStatus: "idle" | "playing" | "paused" | "stopped" | "completed";
  consentAcknowledged: boolean;
  paused: boolean;
  muted: boolean;
  noCount: number;
  lastDemoAt: number;
  createdAt: number;
  events: ServerMessage[];
  latestCard?: CoachingCard;
}

const MAX_EVENTS = 200;
const SESSION_TTL_MS = 30 * 60 * 1000;

export function demoFor(session: StoredSession): DemoScenario | undefined {
  return session.demoId ? getDemoScenario(session.demoId) : undefined;
}

export async function saveSession(session: StoredSession): Promise<void> {
  const payload = {
    ...session,
    events: session.events.slice(-MAX_EVENTS),
  };
  await sql(
    `insert into coaching_sessions (id, payload, updated_at) values ($1, $2::jsonb, now())
     on conflict (id) do update set payload = excluded.payload, updated_at = now()`,
    [session.id, JSON.stringify(payload)],
  );
}

export async function loadSession(id: string): Promise<StoredSession | null> {
  const rows = await sql<{ payload: StoredSession }>("select payload from coaching_sessions where id = $1", [id]);
  const session = rows[0]?.payload;
  if (!session) return null;
  if (session.createdAt < Date.now() - SESSION_TTL_MS) {
    await deleteSession(id);
    return null;
  }
  return session;
}

export async function deleteSession(id: string): Promise<void> {
  await sql("delete from coaching_sessions where id = $1", [id]);
}

export async function countSessions(): Promise<number> {
  const rows = await sql<{ count: string | number }>("select count(*)::int as count from coaching_sessions");
  return Number(rows[0]?.count ?? 0);
}

export async function sweepSessions(): Promise<void> {
  await sql("delete from coaching_sessions where updated_at < now() - interval '30 minutes'");
}
