import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Request, Response, NextFunction } from "express";

type IdentityResult = { verified: boolean };

let identityModule: Promise<{ getIdentity: (request: Request) => Promise<IdentityResult> }> | undefined;

function loadIdentity() {
  identityModule ??= import(
    pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../cursor/identity.js")).href
  ) as Promise<{ getIdentity: (request: Request) => Promise<IdentityResult> }>;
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
    next();
  } catch {
    res.status(401).json({ error: "Sign in to edit playbooks." });
  }
}
