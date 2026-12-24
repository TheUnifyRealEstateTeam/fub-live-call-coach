import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { IncomingHttpHeaders } from "node:http";
import type { Request, Response, NextFunction } from "express";
import { canEditPlaybooks, type ViewerIdentity } from "./access.js";
import { isAdminSession, isFubSession } from "./sessionAuth.js";

type HeaderRequest = { headers: IncomingHttpHeaders };

let identityModule: Promise<{ getIdentity: (request: Request) => Promise<ViewerIdentity> }> | undefined;

function loadIdentity() {
  const candidates = [
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../cursor/identity.js"),
    path.resolve(process.cwd(), "cursor/identity.js"),
  ];
  identityModule ??= (async () => {
    let lastError: unknown;
    for (const candidate of candidates) {
      try {
        return (await import(pathToFileURL(candidate).href)) as {
          getIdentity: (request: Request) => Promise<ViewerIdentity>;
        };
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError;
  })();
  return identityModule;
}

export async function grokTeamAdmin(req: HeaderRequest): Promise<{ ok: boolean; verified: boolean }> {
  try {
    const { getIdentity } = await loadIdentity();
    const identity = await getIdentity(req as Request);
    return { ok: canEditPlaybooks(identity), verified: identity.verified };
  } catch {
    return { ok: false, verified: false };
  }
}

export async function isTeamAdmin(req: HeaderRequest): Promise<boolean> {
  if (isAdminSession(req as Request)) return true;
  return (await grokTeamAdmin(req)).ok;
}

export async function canUsePaidAi(req: HeaderRequest): Promise<boolean> {
  if (await isTeamAdmin(req)) return true;
  const secret = process.env.FUB_EMBEDDED_APP_SECRET?.trim() ?? "";
  return secret !== "" && isFubSession(req as Request);
}

export async function requireViewer(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (isAdminSession(req)) {
    next();
    return;
  }
  const grok = await grokTeamAdmin(req);
  if (grok.ok) {
    next();
    return;
  }
  if (grok.verified) {
    res.status(403).json({ error: "Only the team can edit playbooks." });
    return;
  }
  res.status(401).json({ error: "Sign in to edit playbooks." });
}
