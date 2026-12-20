// Persists capture lifecycle events from content scripts into IndexedDB and
// broadcasts live updates so an open popup can reflect them without polling
// constantly. All writes go straight to IndexedDB (not kept in memory only)
// so a suspended/restarted service worker never loses data.

import * as repo from '../storage/transcript-repository.js';

function broadcast(message) {
  chrome.runtime.sendMessage(message, () => {
    if (chrome.runtime.lastError) {
      // No popup/dashboard listening right now — expected and harmless.
    }
  });
}

export async function handleStartCapture(sessionId, payload) {
  const session = await repo.createSession({
    id: sessionId,
    title: payload.title,
    platform: payload.platform,
    platformLabel: payload.platformLabel,
    meetingUrl: payload.meetingUrl,
    startTime: payload.startTime
  });
  broadcast({ type: 'SESSION_UPDATED', session });
  return session;
}

export async function handleCaptionEntry(sessionId, entry) {
  const saved = await repo.upsertEntry(entry);
  broadcast({ type: 'ENTRY_UPDATED', sessionId, entry: saved });
  return saved;
}

export async function handlePause(sessionId) {
  const session = await repo.setSessionStatus(sessionId, 'paused');
  broadcast({ type: 'SESSION_UPDATED', session });
  return session;
}

export async function handleResume(sessionId) {
  const session = await repo.setSessionStatus(sessionId, 'recording');
  broadcast({ type: 'SESSION_UPDATED', session });
  return session;
}

export async function handleStop(sessionId, endTime) {
  const session = await repo.endSession(sessionId, endTime);
  broadcast({ type: 'SESSION_UPDATED', session });
  return session;
}

export async function handleCaptionsNotAvailable(sessionId) {
  broadcast({ type: 'CAPTIONS_NOT_AVAILABLE', sessionId });
}

/** Appends one raw, pre-merge caption event to the session's raw-event log. */
export async function handleRawEvent(sessionId, event) {
  return repo.addRawEvent({ ...event, meetingId: sessionId });
}
