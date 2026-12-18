// Tracks which tabs currently have an active/paused capture session. We
// deliberately avoid relying on plain in-memory state for anything that
// must survive a service-worker suspend/restart: tab->session mappings are
// persisted to chrome.storage.session (ephemeral, but survives SW restarts
// within the same browser session, which is the only case that matters here
// — a full browser restart ends the meeting tab too).

const MAPPING_PREFIX = 'tabsession_';

export async function setTabSession(tabId, sessionId) {
  await chrome.storage.session.set({ [`${MAPPING_PREFIX}${tabId}`]: sessionId });
}

export async function getTabSession(tabId) {
  const key = `${MAPPING_PREFIX}${tabId}`;
  const result = await chrome.storage.session.get(key);
  return result[key] || null;
}

export async function clearTabSession(tabId) {
  await chrome.storage.session.remove(`${MAPPING_PREFIX}${tabId}`);
}

export function setBadge(tabId, status) {
  const map = {
    capturing: { text: 'REC', color: '#EF4444' },
    paused: { text: 'II', color: '#F59E0B' },
    idle: { text: '', color: '#000000' },
    stopped: { text: '', color: '#000000' }
  };
  const cfg = map[status] || map.idle;
  chrome.action.setBadgeText({ tabId, text: cfg.text });
  chrome.action.setBadgeBackgroundColor({ tabId, color: cfg.color });
}
