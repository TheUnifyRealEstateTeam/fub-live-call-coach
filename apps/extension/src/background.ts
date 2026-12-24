chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
});

chrome.action.onClicked.addListener(async (tab) => {
  if (tab.id) {
    await chrome.sidePanel.open({ tabId: tab.id });
  }
});

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (!tab.url?.includes("followupboss.com")) return;
  if (info.status === "complete") {
    chrome.runtime.sendMessage({ type: "fub.tab", tabId, url: tab.url }).catch(() => undefined);
  }
});

async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT] });
  if (contexts.length > 0) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: [chrome.offscreen.Reason.USER_MEDIA],
    justification: "Capture Follow Up Boss tab audio and microphone for live coaching.",
  });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "capture.start") {
    void (async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) {
        sendResponse({ ok: false, error: "No active tab" });
        return;
      }
      await ensureOffscreen();
      chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id }, (streamId) => {
        chrome.runtime.sendMessage({ type: "offscreen.start", streamId, backendUrl: message.backendUrl });
        sendResponse({ ok: true, tabId: tab.id, url: tab.url });
      });
    })();
    return true;
  }
  if (message?.type === "capture.stop" || message?.type === "capture.mute" || message?.type === "capture.pause") {
    chrome.runtime.sendMessage({ type: `offscreen.${message.type.split(".")[1]}` }).catch(() => undefined);
    sendResponse({ ok: true });
    return false;
  }
  return false;
});
