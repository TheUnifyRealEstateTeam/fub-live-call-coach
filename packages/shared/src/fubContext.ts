export interface FubLeadContext {
  personId: string;
  name: string;
  phone: string;
  email: string;
  stage: string;
  source: string;
  state: "NJ" | "PA" | "";
  tags: string[];
}

function asState(value: unknown): "NJ" | "PA" | "" {
  const text = String(value ?? "").toUpperCase();
  if (text === "PA" || text.includes("PENNSYLVANIA")) return "PA";
  if (text === "NJ" || text.includes("NEW JERSEY")) return "NJ";
  return "";
}

function decodeContext(raw: string): Record<string, unknown> | null {
  try {
    const normalized = raw.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const json = typeof atob === "function" ? atob(padded) : Buffer.from(padded, "base64").toString("utf8");
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function personFrom(context: Record<string, unknown> | null): Record<string, unknown> {
  if (!context) return {};
  const person = context.person;
  if (person && typeof person === "object") return person as Record<string, unknown>;
  return context;
}

export function parseFubPanelSearch(search: string): FubLeadContext {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const decoded = params.get("context") ? decodeContext(params.get("context") as string) : null;
  const person = personFrom(decoded);
  const phones = Array.isArray(person.phones) ? (person.phones as Array<{ value?: string }>) : [];
  const emails = Array.isArray(person.emails) ? (person.emails as Array<{ value?: string }>) : [];
  const tags = Array.isArray(person.tags) ? (person.tags as unknown[]).map(String) : [];
  const addressState =
    person.state ||
    (Array.isArray(person.addresses) ? (person.addresses as Array<{ state?: string }>)[0]?.state : "") ||
    params.get("state");

  return {
    personId: String(person.id ?? params.get("personId") ?? ""),
    name: String(person.name ?? params.get("name") ?? "Open lead"),
    phone: String(phones[0]?.value ?? person.phone ?? params.get("phone") ?? ""),
    email: String(emails[0]?.value ?? person.email ?? params.get("email") ?? ""),
    stage: String(person.stage ?? params.get("stage") ?? ""),
    source: String(person.source ?? params.get("source") ?? ""),
    state: asState(addressState),
    tags: tags.length ? tags : (params.get("tags") ?? "").split(",").map((tag) => tag.trim()).filter(Boolean),
  };
}
