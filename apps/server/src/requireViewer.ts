import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Request, Response, NextFunction } from "express";
import { canEditPlaybooks, type ViewerIdentity } from "./access.js";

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

export async function requireViewer(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { getIdentity } = await loadIdentity();
    const identity = await getIdentity(req);
    if (!identity.verified) {
      res.status(401).json({ error: "Sign in to edit playbooks." });
      return;
    }
    if (!canEditPlaybooks(identity)) {
      res.status(403).json({ error: "Only the team can edit playbooks." });
      return;
    }
    next();
  } catch {
    res.status(401).json({ error: "Sign in to edit playbooks." });
  }
}
