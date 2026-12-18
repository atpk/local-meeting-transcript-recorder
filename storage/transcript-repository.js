// Higher-level transcript data access built on the raw IndexedDB wrapper.
// This is the only module the rest of the extension talks to for persisted
// sessions/entries, so storage/indexeddb.js can change without touching
// callers.

import {
  SESSIONS_STORE,
  ENTRIES_STORE,
  putRecord,
  getRecord,
  deleteRecord,
  getAllRecords,
  getByIndex,
  clearStore
} from './indexeddb.js';

export async function createSession(session) {
  const record = {
    id: session.id,
    title: session.title || 'Untitled meeting',
    platform: session.platform,
    platformLabel: session.platformLabel || session.platform,
    meetingUrl: session.meetingUrl || null,
    startTime: session.startTime,
    endTime: null,
    duration: 0,
    status: 'recording', // recording | paused | completed
    entryCount: 0,
    speakers: []
  };
  await putRecord(SESSIONS_STORE, record);
  return record;
}

export async function getSession(id) {
  return getRecord(SESSIONS_STORE, id);
}

export async function updateSession(id, patch) {
  const existing = (await getRecord(SESSIONS_STORE, id)) || { id };
  const updated = { ...existing, ...patch };
  await putRecord(SESSIONS_STORE, updated);
  return updated;
}

export async function setSessionStatus(id, status) {
  return updateSession(id, { status });
}

export async function endSession(id, endTime) {
  const existing = await getRecord(SESSIONS_STORE, id);
  if (!existing) return null;
  const duration = existing.startTime ? Math.round((endTime - existing.startTime) / 1000) : 0;
  return updateSession(id, { status: 'completed', endTime, duration });
}

/** Upserts an entry by id and keeps the parent session's stats in sync. */
export async function upsertEntry(entry) {
  const existing = await getRecord(ENTRIES_STORE, entry.id);
  await putRecord(ENTRIES_STORE, entry);

  const session = await getRecord(SESSIONS_STORE, entry.meetingId);
  if (session) {
    const speakers = new Set(session.speakers || []);
    if (entry.speaker) speakers.add(entry.speaker);
    const entryCount = existing ? session.entryCount : (session.entryCount || 0) + 1;
    await updateSession(entry.meetingId, { entryCount, speakers: Array.from(speakers) });
  }
  return entry;
}

export async function getSessionEntries(meetingId) {
  const entries = await getByIndex(ENTRIES_STORE, 'meetingId', meetingId);
  return entries.sort((a, b) => a.relativeTimestamp - b.relativeTimestamp || a.timestamp.localeCompare(b.timestamp));
}

export async function getAllSessions() {
  const sessions = await getAllRecords(SESSIONS_STORE);
  return sessions.sort((a, b) => (b.startTime || 0) - (a.startTime || 0));
}

export async function deleteSession(id) {
  const entries = await getByIndex(ENTRIES_STORE, 'meetingId', id);
  await Promise.all(entries.map((e) => deleteRecord(ENTRIES_STORE, e.id)));
  await deleteRecord(SESSIONS_STORE, id);
}

export async function deleteAllSessions() {
  await clearStore(SESSIONS_STORE);
  await clearStore(ENTRIES_STORE);
}

/** Simple local full-text search across session titles and entry text. */
export async function searchSessions(query) {
  const q = (query || '').trim().toLowerCase();
  const sessions = await getAllSessions();
  if (!q) return sessions;

  const allEntries = await getAllRecords(ENTRIES_STORE);
  const matchingMeetingIds = new Set(
    allEntries.filter((e) => e.text.toLowerCase().includes(q)).map((e) => e.meetingId)
  );

  return sessions.filter(
    (s) =>
      (s.title || '').toLowerCase().includes(q) ||
      (s.platformLabel || '').toLowerCase().includes(q) ||
      matchingMeetingIds.has(s.id)
  );
}
