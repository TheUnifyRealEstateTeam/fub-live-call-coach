import type { Playbook } from "@unify/shared";

const KINDS = new Set(["framework", "objection", "script", "stage"]);

function asString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function asStringList(value: unknown, maxItems: number, maxLen: number): string[] | null {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > maxItems) return null;
  const items: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length > maxLen) return null;
    items.push(item);
  }
  return items;
}

export function parsePlaybookInput(
  body: unknown,
  partial: boolean,
): { ok: true; value: Partial<Playbook> & Pick<Playbook, "name" | "kind"> } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Playbook body must be an object" };
  }
  const input = body as Record<string, unknown>;
  const name = input.name == null && partial ? undefined : asString(input.name, 200);
  const kind = input.kind == null && partial ? undefined : typeof input.kind === "string" && KINDS.has(input.kind) ? input.kind : null;
  if (!partial && (!name || !kind)) {
    return { ok: false, error: "name and kind are required" };
  }
  if (input.name != null && !name) return { ok: false, error: "name must be a short string" };
  if (input.kind != null && !kind) return { ok: false, error: "kind is invalid" };

  const triggers = input.triggers === undefined ? undefined : asStringList(input.triggers, 40, 200);
  const responses = input.responses === undefined ? undefined : asStringList(input.responses, 5, 1000);
  if (input.triggers !== undefined && !triggers) return { ok: false, error: "triggers must be a short list of strings" };
  if (input.responses !== undefined && !responses) return { ok: false, error: "responses must be a short list of strings" };

  const value: Partial<Playbook> & Pick<Playbook, "name" | "kind"> = {
    name: (name ?? "") as string,
    kind: (kind ?? "objection") as Playbook["kind"],
  };
  if (partial && name == null) delete (value as Partial<Playbook>).name;
  if (partial && kind == null) delete (value as Partial<Playbook>).kind;
  if (typeof input.id === "string" && input.id.length <= 80) value.id = input.id;
  if (typeof input.category === "string") value.category = input.category.slice(0, 80);
  if (typeof input.frameworkName === "string") value.frameworkName = input.frameworkName.slice(0, 200);
  if (typeof input.frameworkStep === "string") value.frameworkStep = input.frameworkStep.slice(0, 200);
  if (triggers) value.triggers = triggers;
  if (responses) value.responses = responses;
  if (typeof input.followUpQuestion === "string") value.followUpQuestion = input.followUpQuestion.slice(0, 500);
  if (typeof input.tonalityCue === "string") value.tonalityCue = input.tonalityCue.slice(0, 500);
  if (typeof input.complianceNote === "string") value.complianceNote = input.complianceNote.slice(0, 500);
  if (typeof input.body === "string") value.body = input.body.slice(0, 4000);
  if (typeof input.priority === "number" && Number.isFinite(input.priority)) value.priority = input.priority;
  if (typeof input.enabled === "boolean") value.enabled = input.enabled;
  return { ok: true, value };
}

export function clipText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, max);
}
