import * as repo from '../storage/transcript-repository.js';
import { downloadExport } from '../utils/export-manager.js';

const el = {
  searchInput: document.getElementById('searchInput'),
  meetingList: document.getElementById('meetingList'),
  exportSelectedBtn: document.getElementById('exportSelectedBtn'),
  deleteSelectedBtn: document.getElementById('deleteSelectedBtn'),
  deleteAllBtn: document.getElementById('deleteAllBtn'),
  emptyDetail: document.getElementById('emptyDetail'),
  detail: document.getElementById('detail'),
  detailTitle: document.getElementById('detailTitle'),
  detailMeta: document.getElementById('detailMeta'),
  transcriptBody: document.getElementById('transcriptBody'),
  transcriptSearch: document.getElementById('transcriptSearch'),
  exportBtn: document.getElementById('exportBtn'),
  exportOptions: document.getElementById('exportOptions'),
  copyBtn: document.getElementById('copyBtn'),
  deleteBtn: document.getElementById('deleteBtn')
};

let sessions = [];
let selectedIds = new Set();
let activeSessionId = null;
let activeEntries = [];
let transcriptQuery = '';

function pad(n) { return String(n).padStart(2, '0'); }
function hms(totalSeconds) {
  const s = Math.max(0, Math.round(totalSeconds));
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}
function formatDate(ms) {
  if (!ms) return 'Unknown date';
  return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function highlight(text, query) {
  if (!query) return text;
  const idx = text.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return text;
  return `${text.slice(0, idx)}<mark>${text.slice(idx, idx + query.length)}</mark>${text.slice(idx + query.length)}`;
}

async function loadSessions(query = '') {
  sessions = query ? await repo.searchSessions(query) : await repo.getAllSessions();
  renderList();
}

function renderList() {
  updateBulkButtons();
  if (!sessions.length) {
    el.meetingList.innerHTML = '<div class="empty-state">No meetings recorded yet.</div>';
    return;
  }
  el.meetingList.innerHTML = sessions
    .map((s) => {
      const checked = selectedIds.has(s.id) ? 'checked' : '';
      const active = s.id === activeSessionId ? 'active' : '';
      return `
        <div class="meeting-item ${active}" data-id="${s.id}">
          <input type="checkbox" data-select="${s.id}" ${checked} />
          <div class="meeting-item-body" data-open="${s.id}">
            <div class="meeting-item-title">${escapeHtml(s.title || 'Untitled meeting')}</div>
            <div class="meeting-item-meta">
              <span class="status-chip ${s.status}">${s.status}</span>
              <span>${s.platformLabel || s.platform}</span>
              <span>${formatDate(s.startTime)}</span>
              <span>${s.entryCount || 0} entries</span>
            </div>
          </div>
        </div>`;
    })
    .join('');
}

function updateBulkButtons() {
  const n = selectedIds.size;
  el.exportSelectedBtn.disabled = n === 0;
  el.deleteSelectedBtn.disabled = n === 0;
  el.exportSelectedBtn.textContent = n ? `Export selected (${n}) ▾` : 'Export selected ▾';
  el.deleteSelectedBtn.textContent = n ? `Delete selected (${n})` : 'Delete selected';
}

async function openSession(id) {
  activeSessionId = id;
  const [session, entries] = await Promise.all([repo.getSession(id), repo.getSessionEntries(id)]);
  activeEntries = entries;
  renderList();
  if (!session) return;

  el.emptyDetail.classList.add('hidden');
  el.detail.classList.remove('hidden');
  el.detailTitle.textContent = session.title || 'Untitled meeting';
  const duration = session.duration ? hms(session.duration) : (session.status === 'recording' ? 'In progress' : '00:00:00');
  el.detailMeta.innerHTML = `
    <span>${session.platformLabel || session.platform}</span>
    <span>${formatDate(session.startTime)}</span>
    <span>Duration: ${duration}</span>
    <span>${entries.length} entries</span>
    <span>${(session.speakers || []).length} speakers</span>
    <span class="status-chip ${session.status}">${session.status}</span>`;
  renderTranscript();
}

function renderTranscript() {
  if (!activeEntries.length) {
    el.transcriptBody.innerHTML = '<div class="empty-state">No captions were captured in this meeting.</div>';
    return;
  }
  const filtered = transcriptQuery
    ? activeEntries.filter(
        (e) => e.text.toLowerCase().includes(transcriptQuery.toLowerCase()) || (e.speaker || '').toLowerCase().includes(transcriptQuery.toLowerCase())
      )
    : activeEntries;

  if (!filtered.length) {
    el.transcriptBody.innerHTML = '<div class="empty-state">No matches.</div>';
    return;
  }

  el.transcriptBody.innerHTML = filtered
    .map((e) => {
      const speakerLabel = e.speaker
        ? `<span class="entry-speaker">${escapeHtml(e.speaker)}</span>`
        : '<span class="entry-speaker unknown">Unknown speaker</span>';
      return `
        <div class="entry">
          <div class="entry-head">${speakerLabel}<span class="entry-time">[${hms(e.relativeTimestamp)}]</span></div>
          <div class="entry-text">${highlight(escapeHtml(e.text), transcriptQuery)}</div>
        </div>`;
    })
    .join('');
}

// --- events ---------------------------------------------------------------

el.searchInput.addEventListener('input', (e) => loadSessions(e.target.value));

el.meetingList.addEventListener('click', (e) => {
  const checkbox = e.target.closest('[data-select]');
  if (checkbox) {
    const id = checkbox.dataset.select;
    if (checkbox.checked) selectedIds.add(id); else selectedIds.delete(id);
    updateBulkButtons();
    return;
  }
  const open = e.target.closest('[data-open]');
  if (open) openSession(open.dataset.open);
});

el.transcriptSearch.addEventListener('input', (e) => {
  transcriptQuery = e.target.value;
  renderTranscript();
});

el.deleteAllBtn.addEventListener('click', async () => {
  if (!confirm('Permanently delete ALL meeting transcripts stored on this device? This cannot be undone.')) return;
  await repo.deleteAllSessions();
  selectedIds.clear();
  activeSessionId = null;
  el.detail.classList.add('hidden');
  el.emptyDetail.classList.remove('hidden');
  await loadSessions(el.searchInput.value);
});

el.deleteSelectedBtn.addEventListener('click', async () => {
  if (!selectedIds.size) return;
  if (!confirm(`Delete ${selectedIds.size} selected meeting(s)? This cannot be undone.`)) return;
  await Promise.all(Array.from(selectedIds).map((id) => repo.deleteSession(id)));
  if (selectedIds.has(activeSessionId)) {
    activeSessionId = null;
    el.detail.classList.add('hidden');
    el.emptyDetail.classList.remove('hidden');
  }
  selectedIds.clear();
  await loadSessions(el.searchInput.value);
});

el.deleteBtn.addEventListener('click', async () => {
  if (!activeSessionId) return;
  if (!confirm('Delete this meeting transcript? This cannot be undone.')) return;
  await repo.deleteSession(activeSessionId);
  activeSessionId = null;
  el.detail.classList.add('hidden');
  el.emptyDetail.classList.remove('hidden');
  await loadSessions(el.searchInput.value);
});

el.copyBtn.addEventListener('click', async () => {
  const text = activeEntries.map((e) => `[${hms(e.relativeTimestamp)}] ${e.speaker || 'Unknown speaker'}: ${e.text}`).join('\n');
  await navigator.clipboard.writeText(text);
  el.copyBtn.textContent = 'Copied';
  setTimeout(() => { el.copyBtn.textContent = 'Copy'; }, 1200);
});

el.exportBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  el.exportOptions.classList.toggle('hidden');
});
el.exportOptions.addEventListener('click', async (e) => {
  const format = e.target.dataset.format;
  if (!format || !activeSessionId) return;
  const session = await repo.getSession(activeSessionId);
  if (session) await downloadExport(session, activeEntries, format);
  el.exportOptions.classList.add('hidden');
});

el.exportSelectedBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!selectedIds.size) return;
  showBulkExportMenu();
});

function showBulkExportMenu() {
  let menu = document.getElementById('bulkExportMenu');
  if (menu) { menu.remove(); return; }
  menu = document.createElement('div');
  menu.id = 'bulkExportMenu';
  menu.className = 'export-options';
  menu.style.position = 'fixed';
  const rect = el.exportSelectedBtn.getBoundingClientRect();
  menu.style.left = `${rect.left}px`;
  menu.style.top = `${rect.bottom + 4}px`;
  menu.innerHTML = `
    <button data-format="txt">as TXT</button>
    <button data-format="json">as JSON</button>
    <button data-format="srt">as SRT</button>`;
  menu.addEventListener('click', async (e) => {
    const format = e.target.dataset.format;
    if (!format) return;
    for (const id of selectedIds) {
      const session = await repo.getSession(id);
      const entries = await repo.getSessionEntries(id);
      if (session) await downloadExport(session, entries, format);
    }
    menu.remove();
  });
  document.body.appendChild(menu);
  setTimeout(() => {
    document.addEventListener('click', function closeOnce() {
      menu.remove();
      document.removeEventListener('click', closeOnce);
    }, { once: true });
  }, 0);
}

document.addEventListener('click', () => el.exportOptions.classList.add('hidden'));

// Keep the list fresh if a meeting currently being recorded updates live.
chrome.runtime.onMessage.addListener((message) => {
  if (!message || !message.type) return;
  if (message.type === 'SESSION_UPDATED' || message.type === 'ENTRY_UPDATED') {
    loadSessions(el.searchInput.value);
    if (activeSessionId && (message.sessionId === activeSessionId || (message.session && message.session.id === activeSessionId))) {
      openSession(activeSessionId);
    }
  }
});

loadSessions();
