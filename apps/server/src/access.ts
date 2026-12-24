export interface ViewerIdentity {
  verified: boolean;
  kind?: string;
  appVisibility?: string;
  teamRole?: string;
  simulated?: boolean;
}

export function canEditPlaybooks(identity: ViewerIdentity): boolean {
  if (!identity.verified) return false;
  if (identity.kind === "key") return false;
  if (identity.appVisibility === "private") return true;
  if (identity.teamRole === "admin" || identity.teamRole === "member") return true;
  return false;
}

export function corsOriginAllowed(origin: string | undefined, requestHost: string | undefined): boolean {
  if (!origin) return true;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol === "chrome-extension:") return true;
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (requestHost && url.host === requestHost) return true;
  if (url.hostname === "localhost" || url.hostname === "127.0.0.1") return true;
  if (url.protocol === "https:" && (url.hostname === "followupboss.com" || url.hostname.endsWith(".followupboss.com"))) {
    return true;
  }
  if (url.protocol === "https:" && url.hostname === "unify-call-coach.apps.grok.bot") return true;
  return false;
}
