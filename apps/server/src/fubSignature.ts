import { createHmac, timingSafeEqual } from "node:crypto";

export function fubEmbeddedSecret(): string {
  return process.env.FUB_EMBEDDED_APP_SECRET?.trim() ?? "";
}

export function signFubContext(context: string, secret = fubEmbeddedSecret()): string {
  return createHmac("sha256", secret).update(context).digest("hex");
}

export function verifyFubSignature(context: string, signature: string, secret = fubEmbeddedSecret()): boolean {
  if (!secret || !context || !signature) return false;
  const calculated = signFubContext(context, secret);
  const left = Buffer.from(calculated, "utf8");
  const right = Buffer.from(signature.trim().toLowerCase(), "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
