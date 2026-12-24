import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signFubContext, verifyFubSignature } from "../src/fubSignature.js";

describe("Follow Up Boss embedded signature", () => {
  it("accepts the HMAC-SHA256 hex digest of the base64 context", () => {
    const secret = "embedded-secret";
    const context = Buffer.from(JSON.stringify({ example: true }), "utf8").toString("base64");
    const signature = createHmac("sha256", secret).update(context).digest("hex");
    expect(signFubContext(context, secret)).toBe(signature);
    expect(verifyFubSignature(context, signature, secret)).toBe(true);
    expect(verifyFubSignature(context, "00".repeat(32), secret)).toBe(false);
    expect(verifyFubSignature(context, signature, "other-secret")).toBe(false);
  });
});
