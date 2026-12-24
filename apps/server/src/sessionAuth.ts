import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";

export type SessionKind = "fub" | "admin";

export interface SignedSession {
  kind: SessionKind;
  exp: number;
}

const COOKIE = "unify_session";
const FUB_TTL_MS = 2 * 60 * 60 * 1000;
const ADMIN_TTL_MS = 8 * 60 * 60 * 1000;
const localSecret = randomBytes(32).toString("hex");

export function signingSecret(): string {
  return (
    process.env.SESSION_SECRET?.trim() ||
    process.env.TEAM_ADMIN_PASSWORD?.trim() ||
    process.env.FUB_EMBEDDED_APP_SECRET?.trim() ||
    localSecret
  );
}

function encode(payload: SignedSession): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", signingSecret()).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function readSignedToken(token: string | undefined): SignedSession | null {
  if (!token || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", signingSecret()).update(body).digest("base64url");
  const left = Buffer.from(sig);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SignedSession;
    if ((payload.kind !== "fub" && payload.kind !== "admin") || typeof payload.exp !== "number") return null;
    if (payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function issueSessionToken(kind: SessionKind): string {
  const ttl = kind === "admin" ? ADMIN_TTL_MS : FUB_TTL_MS;
  return encode({ kind, exp: Date.now() + ttl });
}

function cookieSecure(req: Request): boolean {
  return req.secure || req.headers["x-forwarded-proto"] === "https";
}

export function setSessionCookie(req: Request, res: Response, token: string, kind: SessionKind): void {
  const maxAge = Math.floor((kind === "admin" ? ADMIN_TTL_MS : FUB_TTL_MS) / 1000);
  const secure = cookieSecure(req);
  const sameSite = secure ? "None" : "Lax";
  const parts = [
    `${COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    `Max-Age=${maxAge}`,
    `SameSite=${sameSite}`,
  ];
  if (secure) parts.push("Secure");
  res.append("Set-Cookie", parts.join("; "));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const secure = cookieSecure(req);
  const sameSite = secure ? "None" : "Lax";
  const parts = [`${COOKIE}=`, "Path=/", "HttpOnly", "Max-Age=0", `SameSite=${sameSite}`];
  if (secure) parts.push("Secure");
  res.append("Set-Cookie", parts.join("; "));
}

function cookieValue(req: { headers: Request["headers"] }): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === COOKIE) return rest.join("=");
  }
  return undefined;
}

export function readRequestSession(req: { headers: Request["headers"] }): SignedSession | null {
  const header = req.headers.authorization;
  const bearer = typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const custom = typeof req.headers["x-unify-session"] === "string" ? req.headers["x-unify-session"] : "";
  return readSignedToken(bearer || custom || cookieValue(req));
}

export function isAdminSession(req: { headers: Request["headers"] }): boolean {
  return readRequestSession(req)?.kind === "admin";
}

export function isFubSession(req: { headers: Request["headers"] }): boolean {
  return readRequestSession(req)?.kind === "fub";
}

export function passwordsMatch(input: string, expected: string): boolean {
  const left = createHmac("sha256", "unify-admin").update(input).digest();
  const right = createHmac("sha256", "unify-admin").update(expected).digest();
  return timingSafeEqual(left, right);
}
