import * as repo from '../storage/transcript-repository.js';
import { downloadExport } from '../utils/export-manager.js';

// Keep in sync with manifest.json's content_scripts.js list — used only to
// inject the capture bundle on demand for sites not auto-matched there.
const CONTENT_SCRIPT_FILES = [
  'utils/logger.js',
  'utils/platform-detector.js',
  'content/core/timestamp-manager.js',
  'content/core/deduplication.js',
  'content/caption-parser.js',
  'content/adapters/base-adapter.js',
  'content/adapters/google-meet.js',
  'content/adapters/microsoft-teams.js',
  'content/adapters/zoom.js',
  'content/adapters/webex.js',
  'content/adapters/generic-adapter.js',
  'content/caption-observer.js',
  'content/core/transcript-engine.js',
  'content/content-script.js'
];

const SPEAKER_COLORS = ['#6366f1', '#ec4899', '#10b981', '#f59e0b', '#06b6d4', '#8b5cf6', '#ef4444', '#14b8a6'];
function speakerColor(name) {
  if (!name) return 'var(--text-muted)';
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return SPEAKER_COLORS[hash % SPEAKER_COLORS.length];
}

const el = {
  banner: document.getElementById('platformBanner'),
  genericCard: document.getElementById('genericCard'),
  genericPickBtn: document.getElementById('genericPickBtn'),
  platformBadge: document.getElementById('platformBadge'),
  statusPill: document.getElementById('statusPill'),
  meetingTitle: document.getElementById('meetingTitle'),
  statDuration: document.getElementById('statDuration'),
  statEntries: document.getElementById('statEntries'),
  statSpeakers: document.getElementById('statSpeakers'),
  startBtn: document.getElementById('startBtn'),
  pauseBtn: document.getElementById('pauseBtn'),
  resumeBtn: document.getElementById('resumeBtn'),
  stopBtn: document.getElementById('stopBtn'),
  exportBtn: document.getElementById('exportBtn'),
  exportOptions: document.getElementById('exportOptions'),
  searchInput: document.getElementById('searchInput'),
  copyBtn: document.getElementById('copyBtn'),
  transcriptList: document.getElementById('transcriptList'),
  historyBtn: document.getElementById('historyBtn')
};

let activeTabId = null;
let activeTabUrl = null;
let tabInfo = null;
let currentSessionId = null;
let entriesById = new Map();
let durationTimer = null;
let searchQuery = '';

function pad(n) { return String(n).padStart(2, '0'); }
function hms(totalSeconds) {
  const s = Math.max(0, Math.round(totalSeconds));
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

async function sendToTab(message) {
  if (activeTabId == null) return null;
  try {
    return await chrome.tabs.sendMessage(activeTabId, message);
  } catch (e) {
    return null;
  }
}

// chrome://, chrome-extension://, the Web Store, PDF viewer, etc. can never
// be scripted (not even with activeTab) — skip injection entirely there
// instead of letting chrome.scripting.executeScript fail and log an error.
function isScriptableUrl(url) {
  return !!url && /^https?:\/\//.test(url);
}

async function ensureContentScript() {
  if (!isScriptableUrl(activeTabUrl)) return false;
  const pong = await sendToTab({ type: 'PING' });
  if (pong) return true;
  try {
    await chrome.scripting.executeScript({ target: { tabId: activeTabId }, files: CONTENT_SCRIPT_FILES });
    return true;
  } catch (e) {
    console.error('[MTR][popup] injection failed', e);
    return false;
  }
}

function renderStatus(engineState) {
  const status = engineState ? engineState.status : 'idle';
  el.statusPill.className = `pill ${status}`;
  el.statusPill.textContent =
    status === 'capturing' ? 'Capturing' : status === 'paused' ? 'Paused' : status === 'stopped' ? 'Saved' : 'Not capturing';

  el.startBtn.classList.toggle('hidden', status === 'capturing' || status === 'paused');
  el.pauseBtn.classList.toggle('hidden', status !== 'capturing');
  el.resumeBtn.classList.toggle('hidden', status !== 'paused');
  el.stopBtn.classList.toggle('hidden', status === 'idle');
  el.exportBtn.disabled = !currentSessionId;

  if (engineState && engineState.startTime && (status === 'capturing' || status === 'paused')) {
    startDurationTimer(engineState.startTime);
  } else {
    stopDurationTimer();
  }
}

function startDurationTimer(startTime) {
  stopDurationTimer();
  const tick = () => { el.statDuration.textContent = hms((Date.now() - startTime) / 1000); };
  tick();
  durationTimer = setInterval(tick, 1000);
}
function stopDurationTimer() {
  if (durationTimer) clearInterval(durationTimer);
  durationTimer = null;
}

function renderMeetingInfo() {
  if (!tabInfo) {
    el.platformBadge.textContent = '—';
    el.meetingTitle.textContent = 'No meeting detected';
    return;
  }
  el.platformBadge.textContent = tabInfo.platformLabel || tabInfo.platform;
  const state = tabInfo.engineState;
  el.meetingTitle.textContent = (state && state.meetingTitle) || tabInfo.url || 'Meeting';

  const showGeneric = tabInfo.platform === 'generic' && !currentSessionId;
  el.genericCard.classList.toggle('hidden', !showGeneric);

  const captionsMissing = tabInfo.platform !== 'generic' && !tabInfo.captionsDetected && !currentSessionId;
  el.banner.classList.toggle('hidden', !captionsMissing);
  if (captionsMissing) {
    el.banner.textContent = 'Live captions were not detected yet. Enable captions ("CC") in your meeting app, then press Start Capture.';
  }
}

function highlightMatch(text, query) {
  if (!query) return text;
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return text;
  const before = text.slice(0, idx);
  const match = text.slice(idx, idx + query.length);
  const after = text.slice(idx + query.length);
  return `${before}<mark>${match}</mark>${after}`;
}

function renderTranscript() {
  const entries = Array.from(entriesById.values()).sort((a, b) => a.relativeTimestamp - b.relativeTimestamp);
  const filtered = searchQuery
    ? entries.filter(
        (e) => e.text.toLowerCase().includes(searchQuery.toLowerCase()) || (e.speaker || '').toLowerCase().includes(searchQuery.toLowerCase())
      )
    : entries;

  el.statEntries.textContent = String(entries.length);
  el.statSpeakers.textContent = String(new Set(entries.filter((e) => e.speaker).map((e) => e.speaker)).size);

  if (!filtered.length) {
    el.transcriptList.innerHTML = `<div class="empty-state">${
      entries.length ? 'No matches.' : 'Captions will appear here once capture starts.'
    }</div>`;
    return;
  }

  const wasAtBottom = el.transcriptList.scrollTop + el.transcriptList.clientHeight >= el.transcriptList.scrollHeight - 20;

  el.transcriptList.innerHTML = filtered
    .map((entry) => {
      const speakerLabel = entry.speaker
        ? `<span class="entry-speaker" style="color:${speakerColor(entry.speaker)}">${escapeHtml(entry.speaker)}</span>`
        : '<span class="entry-speaker unknown">Unknown speaker</span>';
      return `
        <div class="entry ${entry.isFinal ? '' : 'partial'}">
          <div class="entry-head">
            ${speakerLabel}
            <span class="entry-time">${hms(entry.relativeTimestamp)}</span>
          </div>
          <div class="entry-text">${highlightMatch(escapeHtml(entry.text), searchQuery)}</div>
        </div>`;
    })
    .join('');

  if (wasAtBottom) el.transcriptList.scrollTop = el.transcriptList.scrollHeight;
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function loadEntriesForSession(sessionId) {
  entriesById = new Map();
  if (!sessionId) { renderTranscript(); return; }
  const entries = await repo.getSessionEntries(sessionId);
  entries.forEach((e) => entriesById.set(e.id, e));
  renderTranscript();
}

async function refreshTabInfo() {
  if (activeTabId == null) return;
  tabInfo = await sendToTab({ type: 'GET_TAB_INFO' });
  const state = tabInfo && tabInfo.engineState;
  currentSessionId = state && state.status !== 'idle' ? state.sessionId : null;
  renderMeetingInfo();
  renderStatus(state);
  await loadEntriesForSession(currentSessionId);
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  activeTabId = tab.id;
  activeTabUrl = tab.url || null;

  if (!isScriptableUrl(activeTabUrl)) {
    el.startBtn.disabled = true;
    el.banner.textContent = 'Open this on a meeting tab (Google Meet, Teams, Zoom, Webex, or any other page) to capture captions.';
    el.banner.classList.remove('hidden');
    return;
  }

  await ensureContentScript();
  await refreshTabInfo();
}

// --- controls -----------------------------------------------------------

el.startBtn.addEventListener('click', async () => {
  await ensureContentScript();
  const state = await sendToTab({ type: 'START_CAPTURE' });
  currentSessionId = state && state.sessionId;
  renderStatus(state);
  await refreshTabInfo();
});

el.pauseBtn.addEventListener('click', async () => {
  const state = await sendToTab({ type: 'PAUSE_CAPTURE' });
  renderStatus(state);
});

el.resumeBtn.addEventListener('click', async () => {
  const state = await sendToTab({ type: 'RESUME_CAPTURE' });
  renderStatus(state);
});

el.stopBtn.addEventListener('click', async () => {
  const state = await sendToTab({ type: 'STOP_CAPTURE' });
  renderStatus(state);
  await refreshTabInfo();
});

el.genericPickBtn.addEventListener('click', async () => {
  await ensureContentScript();
  await sendToTab({ type: 'START_GENERIC_PICKER' });
  window.close();
});

el.exportBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  el.exportOptions.classList.toggle('hidden');
});
document.addEventListener('click', () => el.exportOptions.classList.add('hidden'));

el.exportOptions.addEventListener('click', async (e) => {
  const format = e.target.dataset.format;
  if (!format || !currentSessionId) return;
  const session = await repo.getSession(currentSessionId);
  const entries = await repo.getSessionEntries(currentSessionId);
  if (session) await downloadExport(session, entries, format);
  el.exportOptions.classList.add('hidden');
});

el.searchInput.addEventListener('input', (e) => {
  searchQuery = e.target.value;
  renderTranscript();
});

el.copyBtn.addEventListener('click', async () => {
  const entries = Array.from(entriesById.values()).sort((a, b) => a.relativeTimestamp - b.relativeTimestamp);
  const text = entries.map((e) => `[${hms(e.relativeTimestamp)}] ${e.speaker || 'Unknown speaker'}: ${e.text}`).join('\n');
  await navigator.clipboard.writeText(text);
  el.copyBtn.textContent = 'Copied';
  setTimeout(() => { el.copyBtn.textContent = 'Copy'; }, 1200);
});

el.historyBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('dashboard/history.html') });
});

// Live updates pushed from the background service worker while this popup
// is open (capture itself continues even when the popup is closed).
chrome.runtime.onMessage.addListener((message) => {
  if (!message || !message.type) return;
  if (message.type === 'ENTRY_UPDATED' && message.sessionId === currentSessionId) {
    entriesById.set(message.entry.id, message.entry);
    renderTranscript();
  }
  if (message.type === 'SESSION_UPDATED' && message.session && message.session.id === currentSessionId) {
    el.exportBtn.disabled = false;
  }
  if (message.type === 'CAPTIONS_NOT_AVAILABLE' && message.sessionId === currentSessionId) {
    el.banner.classList.remove('hidden');
    el.banner.textContent = 'Still no captions detected on this page. Make sure captions ("CC") are turned on in the meeting.';
  }
});

init();
