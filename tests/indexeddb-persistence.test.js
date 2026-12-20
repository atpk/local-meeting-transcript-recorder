const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeIndexedDB } = require('./mocks/fake-indexeddb.js');

// Install the fake before anything imports storage/indexeddb.js, which reads
// the global `indexedDB` only at call time (not at import time), so the
// order here just needs to precede the first actual DB operation.
const fake = createFakeIndexedDB();
global.indexedDB = fake;

const DB_NAME = 'mtr_transcripts';

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Simulates "the extension was already installed and recorded meetings
 * before the raw-events feature shipped": writes sessions/entries directly
 * into a v1 database, bypassing storage/indexeddb.js entirely (which only
 * knows how to open at its current, hardcoded version).
 */
async function seedExistingV1Database() {
  const req = fake.open(DB_NAME, 1);
  req.onupgradeneeded = (e) => {
    const db = e.target.result;
    const sessions = db.createObjectStore('sessions', { keyPath: 'id' });
    sessions.createIndex('startTime', 'startTime');
    const entries = db.createObjectStore('entries', { keyPath: 'id' });
    entries.createIndex('meetingId', 'meetingId');
  };
  const db = await reqToPromise(req);
  const tx = db.transaction(['sessions', 'entries'], 'readwrite');
  await reqToPromise(
    tx.objectStore('sessions').put({
      id: 'pre_existing_meeting',
      title: 'Quarterly Planning (recorded before this update)',
      platform: 'google-meet',
      platformLabel: 'Google Meet',
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
      startTime: 1700000000000,
      endTime: 1700003600000,
      duration: 3600,
      status: 'completed',
      entryCount: 1,
      speakers: ['Pranav']
    })
  );
  await reqToPromise(
    tx.objectStore('entries').put({
      id: 'pre_existing_entry_1',
      meetingId: 'pre_existing_meeting',
      speaker: 'Pranav',
      text: 'This entry was saved before raw-event storage existed.',
      timestamp: '2023-11-14T22:13:20.000Z',
      relativeTimestamp: 12,
      platform: 'google-meet',
      isFinal: true
    })
  );
  db.close();
}

test('upgrading the database schema (v1 -> v2) preserves pre-existing sessions and entries untouched', async () => {
  await seedExistingV1Database();

  // Now exercise the real module, which opens at its current DB_VERSION (2)
  // and should only ADD the rawEvents store, never touch the old ones.
  const repo = await import('../storage/transcript-repository.js');

  const sessions = await repo.getAllSessions();
  assert.ok(sessions.some((s) => s.id === 'pre_existing_meeting'), 'pre-existing session must still be present');

  const entries = await repo.getSessionEntries('pre_existing_meeting');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].text, 'This entry was saved before raw-event storage existed.');

  // The new store works going forward without disturbing the above.
  await repo.addRawEvent({ meetingId: 'pre_existing_meeting', streamId: 's1', text: 'raw fragment', timestamp: 1700000001000 });
  const rawEvents = await repo.getRawEvents('pre_existing_meeting');
  assert.equal(rawEvents.length, 1);
  assert.equal(rawEvents[0].text, 'raw fragment');

  // Old data is still exactly as it was.
  const sessionAgain = await repo.getSession('pre_existing_meeting');
  assert.equal(sessionAgain.entryCount, 1);
  assert.equal(sessionAgain.status, 'completed');
});

test('a full session lifecycle persists correctly: create, add entries, correct one, stop, and read back', async () => {
  const repo = await import('../storage/transcript-repository.js');

  const session = await repo.createSession({
    id: 'session_lifecycle_1',
    title: 'Sprint Review',
    platform: 'google-meet',
    platformLabel: 'Google Meet',
    meetingUrl: 'https://meet.google.com/xyz-abcd-efg',
    startTime: 1700100000000
  });
  assert.equal(session.status, 'recording');

  await repo.upsertEntry({
    id: 'e1',
    meetingId: 'session_lifecycle_1',
    speaker: 'John',
    text: 'We will deploy it on Thursday.',
    timestamp: '2023-11-16T01:20:00.000Z',
    relativeTimestamp: 5,
    platform: 'google-meet',
    isFinal: true
  });

  // A correction reuses the same id (this is exactly what the merging engine
  // does for scenario E) — must overwrite in place, not create a 2nd entry.
  await repo.upsertEntry({
    id: 'e1',
    meetingId: 'session_lifecycle_1',
    speaker: 'John',
    text: 'We will deploy it on Friday.',
    timestamp: '2023-11-16T01:20:00.000Z',
    relativeTimestamp: 5,
    platform: 'google-meet',
    isFinal: true
  });

  await repo.upsertEntry({
    id: 'e2',
    meetingId: 'session_lifecycle_1',
    speaker: 'Sarah',
    text: 'Sounds good to me.',
    timestamp: '2023-11-16T01:20:10.000Z',
    relativeTimestamp: 15,
    platform: 'google-meet',
    isFinal: true
  });

  const entries = await repo.getSessionEntries('session_lifecycle_1');
  assert.equal(entries.length, 2, 'the correction must not have created a 3rd entry');
  assert.equal(entries[0].text, 'We will deploy it on Friday.');

  const afterEntries = await repo.getSession('session_lifecycle_1');
  assert.equal(afterEntries.entryCount, 2, 'entryCount must not double-count the correction');
  assert.deepEqual(afterEntries.speakers.sort(), ['John', 'Sarah']);

  // Stop & save: finalization.
  const ended = await repo.endSession('session_lifecycle_1', 1700100060000);
  assert.equal(ended.status, 'completed');
  assert.equal(ended.duration, 60);

  // Meeting history remains readable afterwards.
  const reread = await repo.getSession('session_lifecycle_1');
  assert.equal(reread.status, 'completed');
  const rereadEntries = await repo.getSessionEntries('session_lifecycle_1');
  assert.equal(rereadEntries.length, 2);
});

test('deleting a session removes its entries and raw events but leaves other sessions alone', async () => {
  const repo = await import('../storage/transcript-repository.js');

  await repo.createSession({ id: 'session_to_delete', title: 'Temp', platform: 'google-meet', startTime: 1 });
  await repo.upsertEntry({
    id: 'del_e1',
    meetingId: 'session_to_delete',
    speaker: null,
    text: 'will be deleted',
    timestamp: '2023-11-16T00:00:00.000Z',
    relativeTimestamp: 0,
    platform: 'google-meet',
    isFinal: true
  });
  await repo.addRawEvent({ meetingId: 'session_to_delete', streamId: 's1', text: 'raw', timestamp: 1 });

  await repo.createSession({ id: 'session_to_keep', title: 'Keep me', platform: 'google-meet', startTime: 2 });

  await repo.deleteSession('session_to_delete');

  assert.equal(await repo.getSession('session_to_delete'), undefined);
  assert.deepEqual(await repo.getSessionEntries('session_to_delete'), []);
  assert.deepEqual(await repo.getRawEvents('session_to_delete'), []);

  const kept = await repo.getSession('session_to_keep');
  assert.ok(kept, 'an unrelated session must survive deleting a different one');
});

test('searchSessions matches on title and on entry text across sessions', async () => {
  const repo = await import('../storage/transcript-repository.js');

  await repo.createSession({ id: 'search_session_1', title: 'Budget Review', platform: 'google-meet', startTime: 10 });
  await repo.upsertEntry({
    id: 'search_e1',
    meetingId: 'search_session_1',
    speaker: 'Alice',
    text: 'The roadmap for next quarter looks solid.',
    timestamp: '2023-11-16T00:00:00.000Z',
    relativeTimestamp: 0,
    platform: 'google-meet',
    isFinal: true
  });

  const byTitle = await repo.searchSessions('budget');
  assert.ok(byTitle.some((s) => s.id === 'search_session_1'));

  const byEntryText = await repo.searchSessions('roadmap');
  assert.ok(byEntryText.some((s) => s.id === 'search_session_1'));

  const noMatch = await repo.searchSessions('nonexistent-keyword-xyz');
  assert.ok(!noMatch.some((s) => s.id === 'search_session_1'));
});
