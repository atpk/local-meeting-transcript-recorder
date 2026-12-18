import { registerMessageHandlers } from './message-handler.js';
import * as tabManager from './tab-manager.js';
import * as repo from '../storage/transcript-repository.js';

// Registered synchronously at top-level evaluation so Chrome re-delivers
// these events even after the service worker has been suspended and woken
// back up — do not move this inside a conditional or async callback.
registerMessageHandlers();

chrome.runtime.onInstalled.addListener(() => {
  console.info('[MTR] extension installed/updated');
});

// If a tab with an active capture is closed, cleanly close out its session
// (status + endTime) instead of leaving it stuck as "recording" forever.
// Transcript entries up to that point are already durably saved in
// IndexedDB because the content script persisted them incrementally.
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const sessionId = await tabManager.getTabSession(tabId);
  if (!sessionId) return;
  const session = await repo.getSession(sessionId);
  if (session && (session.status === 'recording' || session.status === 'paused')) {
    await repo.endSession(sessionId, Date.now());
  }
  await tabManager.clearTabSession(tabId);
});
