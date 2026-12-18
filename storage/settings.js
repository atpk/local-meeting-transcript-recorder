// Lightweight preferences stored in chrome.storage.local. Never used for
// transcript data (that belongs in IndexedDB — see transcript-repository.js).

const DEFAULTS = {
  theme: 'system', // 'light' | 'dark' | 'system'
  autoScroll: true,
  hasSeenPrivacyNotice: false
};

export async function getSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULTS));
  return { ...DEFAULTS, ...stored };
}

export async function setSetting(key, value) {
  await chrome.storage.local.set({ [key]: value });
}

export async function setSettings(patch) {
  await chrome.storage.local.set(patch);
}
