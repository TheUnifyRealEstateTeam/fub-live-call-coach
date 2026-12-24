import { createHmac, timingSafeEqual } from "node:crypto";
import { decodeFubQueryValue, fubContextCandidates, readRawQueryParam } from "@unify/shared";

export function fubEmbeddedSecret(): string {
  return process.env.FUB_EMBEDDED_APP_SECRET?.trim() ?? "";
}

export function signFubContext(context: string, secret = fubEmbeddedSecret()): string {
  return createHmac("sha256", secret).update(context).digest("hex");
}

function signaturesMatch(calculated: string, signature: string): boolean {
  const left = Buffer.from(calculated, "utf8");
  const right = Buffer.from(signature.trim().toLowerCase(), "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function verifyFubSignature(context: string, signature: string, secret = fubEmbeddedSecret()): boolean {
  if (!secret || !context || !signature) return false;
  const decodedSignature = decodeFubQueryValue(signature).trim();
  for (const candidate of fubContextCandidates(context)) {
    if (signaturesMatch(signFubContext(candidate, secret), decodedSignature || signature)) return true;
  }
  return false;
}

export function readFubEmbedAuth(source: { originalUrl?: string; url?: string; query?: Record<string, unknown> }): {
  context: string;
  signature: string;
} {
  const rawUrl = source.originalUrl || source.url || "";
  const queryIndex = rawUrl.indexOf("?");
  const search = queryIndex >= 0 ? rawUrl.slice(queryIndex) : "";
  const rawContext = readRawQueryParam(search, "context");
  const rawSignature = readRawQueryParam(search, "signature");
  const queryContext = typeof source.query?.context === "string" ? source.query.context : "";
  const querySignature = typeof source.query?.signature === "string" ? source.query.signature : "";
  return {
    context: decodeFubQueryValue(rawContext || queryContext),
    signature: decodeFubQueryValue(rawSignature || querySignature),
  };
}
