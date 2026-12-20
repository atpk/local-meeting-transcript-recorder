// Single chrome.runtime.onMessage router. The popup and dashboard read/write
// IndexedDB directly (they have native access to it), so the only messages
// the background worker needs to handle are capture lifecycle events coming
// from content scripts — this is the part that must survive popup closures
// and service-worker suspends, so it persists straight to IndexedDB here.

import * as sessionManager from './session-manager.js';
import * as tabManager from './tab-manager.js';

async function handleFromContentScript(message, sender) {
  const tabId = sender.tab && sender.tab.id;
  const { sessionId } = message;

  switch (message.type) {
    case 'START_CAPTURE_ACK': {
      await sessionManager.handleStartCapture(sessionId, message);
      if (tabId != null) {
        await tabManager.setTabSession(tabId, sessionId);
        tabManager.setBadge(tabId, 'capturing');
      }
      return { ok: true };
    }
    case 'CAPTION_ENTRY':
      await sessionManager.handleCaptionEntry(sessionId, message.entry);
      return { ok: true };
    case 'CAPTURE_PAUSED':
      await sessionManager.handlePause(sessionId);
      if (tabId != null) tabManager.setBadge(tabId, 'paused');
      return { ok: true };
    case 'CAPTURE_RESUMED':
      await sessionManager.handleResume(sessionId);
      if (tabId != null) tabManager.setBadge(tabId, 'capturing');
      return { ok: true };
    case 'STOP_CAPTURE':
      await sessionManager.handleStop(sessionId, message.endTime);
      if (tabId != null) {
        tabManager.setBadge(tabId, 'idle');
        await tabManager.clearTabSession(tabId);
      }
      return { ok: true };
    case 'CAPTIONS_NOT_AVAILABLE':
      await sessionManager.handleCaptionsNotAvailable(sessionId);
      return { ok: true };
    case 'RAW_CAPTION_EVENT':
      await sessionManager.handleRawEvent(sessionId, message.event);
      return { ok: true };
    case 'GENERIC_CAPTURE_STARTED':
      if (tabId != null && message.state && message.state.sessionId) {
        await tabManager.setTabSession(tabId, message.state.sessionId);
        tabManager.setBadge(tabId, 'capturing');
      }
      return { ok: true };
    default:
      return undefined;
  }
}

export function registerMessageHandlers() {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || !message.type || !sender.tab) return undefined; // only content-script events are routed here

    handleFromContentScript(message, sender)
      .then((result) => sendResponse(result))
      .catch((err) => {
        console.error('[MTR][background] handler error', err);
        sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
      });

    return true; // keep the message channel open for the async response
  });
}
