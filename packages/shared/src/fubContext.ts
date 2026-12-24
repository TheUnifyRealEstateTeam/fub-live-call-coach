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

/** Read a query value without turning `+` into a space (Base64 contexts use `+`). */
export function readRawQueryParam(search: string, key: string): string {
  const query = search.startsWith("?") ? search.slice(1) : search;
  if (!query) return "";
  for (const part of query.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const rawKey = eq === -1 ? part : part.slice(0, eq);
    const rawValue = eq === -1 ? "" : part.slice(eq + 1);
    let decodedKey = rawKey;
    try {
      decodedKey = decodeURIComponent(rawKey);
    } catch {
      decodedKey = rawKey;
    }
    if (rawKey === key || decodedKey === key) return rawValue;
  }
  return "";
}

/** Percent-decode a Follow Up Boss query value while keeping Base64 `+` characters. */
export function decodeFubQueryValue(raw: string): string {
  if (!raw) return "";
  try {
    return decodeURIComponent(raw.replace(/\+/g, "%2B"));
  } catch {
    return raw;
  }
}

function padBase64(value: string): string {
  return value + "=".repeat((4 - (value.length % 4)) % 4);
}

function unpadBase64(value: string): string {
  return value.replace(/=+$/g, "");
}

function toStandardBase64(value: string): string {
  return value.replace(/-/g, "+").replace(/_/g, "/");
}

function toUrlSafeBase64(value: string): string {
  return value.replace(/\+/g, "-").replace(/\//g, "_");
}

export function fubContextCandidates(raw: string): string[] {
  const values = new Set<string>();
  const add = (value: string) => {
    if (!value) return;
    values.add(value);
    values.add(value.replace(/ /g, "+"));
    values.add(value.replace(/\+/g, " "));
    const standard = toStandardBase64(value);
    const urlSafe = toUrlSafeBase64(value);
    values.add(standard);
    values.add(urlSafe);
    values.add(padBase64(standard));
    values.add(unpadBase64(standard));
    values.add(padBase64(urlSafe));
    values.add(unpadBase64(urlSafe));
  };
  add(raw);
  add(decodeFubQueryValue(raw));
  try {
    add(decodeURIComponent(raw));
  } catch {
    // Keep the raw value when it is not valid percent-encoding.
  }
  return [...values];
}

function decodeBase64Json(raw: string): Record<string, unknown> | null {
  try {
    const normalized = raw.replace(/ /g, "+").replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const json = typeof atob === "function" ? atob(padded) : Buffer.from(padded, "base64").toString("utf8");
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function decodeContext(raw: string): Record<string, unknown> | null {
  for (const candidate of fubContextCandidates(raw)) {
    const parsed = decodeBase64Json(candidate);
    if (parsed) return parsed;
  }
  return null;
}

function personFrom(context: Record<string, unknown> | null): Record<string, unknown> {
  if (!context) return {};
  const person = context.person;
  if (person && typeof person === "object") return person as Record<string, unknown>;
  return context;
}

function textField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function fubPersonName(person: Record<string, unknown>, fallback = ""): string {
  const joined = [textField(person.firstName), textField(person.lastName)].filter(Boolean).join(" ");
  return joined || textField(person.name) || fallback;
}

export function fubPersonStage(stage: unknown): string {
  if (typeof stage === "string") return stage.trim();
  if (stage && typeof stage === "object" && "name" in stage) {
    return textField((stage as { name?: unknown }).name);
  }
  return "";
}

export function parseFubPanelSearch(search: string): FubLeadContext {
  const rawContext = readRawQueryParam(search, "context");
  const decoded = rawContext ? decodeContext(rawContext) : null;
  const person = personFrom(decoded);
  const phones = Array.isArray(person.phones) ? (person.phones as Array<{ value?: string }>) : [];
  const emails = Array.isArray(person.emails) ? (person.emails as Array<{ value?: string }>) : [];
  const tags = Array.isArray(person.tags) ? (person.tags as unknown[]).map(String) : [];
  const queryName = decodeFubQueryValue(readRawQueryParam(search, "name")).replace(/\+/g, " ");
  const queryStage = decodeFubQueryValue(readRawQueryParam(search, "stage")).replace(/\+/g, " ");
  const queryState = decodeFubQueryValue(readRawQueryParam(search, "state"));
  const queryPersonId = decodeFubQueryValue(readRawQueryParam(search, "personId"));
  const queryPhone = decodeFubQueryValue(readRawQueryParam(search, "phone"));
  const queryEmail = decodeFubQueryValue(readRawQueryParam(search, "email"));
  const querySource = decodeFubQueryValue(readRawQueryParam(search, "source"));
  const queryTags = decodeFubQueryValue(readRawQueryParam(search, "tags"));
  const addressState =
    person.state ||
    (Array.isArray(person.addresses) ? (person.addresses as Array<{ state?: string }>)[0]?.state : "") ||
    queryState;

  return {
    personId: String(person.id ?? queryPersonId ?? ""),
    name: fubPersonName(person, queryName || "Open lead"),
    phone: String(phones[0]?.value ?? person.phone ?? queryPhone ?? ""),
    email: String(emails[0]?.value ?? person.email ?? queryEmail ?? ""),
    stage: fubPersonStage(person.stage) || fubPersonStage(queryStage),
    source: textField(person.source) || querySource,
    state: asState(addressState),
    tags: tags.length ? tags : queryTags.split(",").map((tag) => tag.trim()).filter(Boolean),
  };
}
