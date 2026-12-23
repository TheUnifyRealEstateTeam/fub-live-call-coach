function textOf(selector: string): string {
  return document.querySelector(selector)?.textContent?.trim() ?? "";
}

function detectState(blob: string): "NJ" | "PA" | "" {
  if (/\b(PA|Pennsylvania|Philadelphia|Pittsburgh|Bethlehem|Allentown)\b/i.test(blob)) return "PA";
  if (/\b(NJ|New Jersey|Cherry Hill|Hoboken|Jersey City|Newark)\b/i.test(blob)) return "NJ";
  return "";
}

function readContact() {
  const href = location.href;
  const match = href.match(/\/people\/view\/(\d+)/) || href.match(/[?&]id=(\d+)/);
  const body = document.body?.innerText ?? "";
  const name =
    textOf("h1") ||
    textOf("[data-testid='person-name']") ||
    textOf(".person-name") ||
    "";
  const phone = body.match(/\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}/)?.[0] ?? "";
  const email = body.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] ?? "";
  const stage = textOf("[data-testid='stage']") || (body.match(/Stage\s*[:\n]\s*([^\n]+)/i)?.[1] ?? "");
  const source = textOf("[data-testid='source']") || (body.match(/Source\s*[:\n]\s*([^\n]+)/i)?.[1] ?? "");
  const address = textOf("[data-testid='address']") || (body.match(/\d+\s+[A-Za-z0-9 .]+(?:NJ|PA|New Jersey|Pennsylvania)[^\n]*/i)?.[0] ?? "");
  return {
    contactId: match?.[1] ?? null,
    url: href,
    name,
    phone,
    email,
    stage: stage.slice(0, 80),
    source: source.slice(0, 80),
    address: address.slice(0, 120),
    state: detectState(`${address} ${body.slice(0, 2000)}`),
    tags: Array.from(document.querySelectorAll("[class*='tag'], [data-testid*='tag']"))
      .map((node) => node.textContent?.trim() ?? "")
      .filter(Boolean)
      .slice(0, 8),
  };
}

function publish() {
  chrome.runtime.sendMessage({ type: "fub.contact", ...readContact() }).catch(() => undefined);
}

publish();
const observer = new MutationObserver(() => publish());
observer.observe(document.documentElement, { childList: true, subtree: true });
window.addEventListener("popstate", publish);
