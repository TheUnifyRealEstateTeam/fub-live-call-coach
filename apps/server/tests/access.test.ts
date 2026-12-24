import { describe, expect, it } from "vitest";
import { canEditPlaybooks, corsOriginAllowed } from "../src/access.js";

describe("public access rules", () => {
  it("lets team members edit playbooks and refuses other signed-in users", () => {
    expect(canEditPlaybooks({ verified: true, kind: "person", appVisibility: "team", teamRole: "member" })).toBe(true);
    expect(canEditPlaybooks({ verified: true, kind: "person", appVisibility: "team", teamRole: "admin" })).toBe(true);
    expect(canEditPlaybooks({ verified: true, kind: "person", appVisibility: "public" })).toBe(false);
    expect(canEditPlaybooks({ verified: true, kind: "key", appVisibility: "public" })).toBe(false);
    expect(canEditPlaybooks({ verified: false })).toBe(false);
  });

  it("allows the app, Follow Up Boss, and the Chrome extension, and refuses other sites", () => {
    expect(corsOriginAllowed("https://unify-call-coach.apps.grok.bot", "unify-call-coach.apps.grok.bot")).toBe(true);
    expect(corsOriginAllowed("https://app.followupboss.com", "unify-call-coach.apps.grok.bot")).toBe(true);
    expect(corsOriginAllowed("https://unify.followupboss.com", "unify-call-coach.apps.grok.bot")).toBe(true);
    expect(corsOriginAllowed("chrome-extension://abcdef", "unify-call-coach.apps.grok.bot")).toBe(true);
    expect(corsOriginAllowed("https://evil.example", "unify-call-coach.apps.grok.bot")).toBe(false);
  });
});
