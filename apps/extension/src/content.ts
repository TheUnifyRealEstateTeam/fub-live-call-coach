function readContact() {
  const href = location.href;
  const match = href.match(/\/people\/view\/(\d+)/) || href.match(/[?&]id=(\d+)/);
  const name =
    document.querySelector("h1")?.textContent?.trim() ||
    document.querySelector("[data-testid='person-name']")?.textContent?.trim() ||
    "";
  return {
    contactId: match?.[1] ?? null,
    url: href,
    name,
  };
}

function publish() {
  chrome.runtime.sendMessage({ type: "fub.contact", ...readContact() }).catch(() => undefined);
}

publish();
const observer = new MutationObserver(() => publish());
observer.observe(document.documentElement, { childList: true, subtree: true });
window.addEventListener("popstate", publish);
