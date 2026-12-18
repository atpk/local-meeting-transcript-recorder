const test = require('node:test');
const assert = require('node:assert/strict');

const fixtureSession = {
  id: 'sess_1',
  title: 'Project Discussion',
  platform: 'google-meet',
  platformLabel: 'Google Meet',
  meetingUrl: 'https://meet.google.com/abc-defg-hij',
  startTime: new Date('2026-12-18T10:00:00.000Z').getTime(),
  endTime: new Date('2026-12-18T10:30:00.000Z').getTime(),
  duration: 1800,
  status: 'completed',
  speakers: ['John Doe', 'Sarah']
};

const fixtureEntries = [
  {
    id: 'e1',
    meetingId: 'sess_1',
    speaker: 'John Doe',
    text: 'We need to finalize the architecture.',
    timestamp: '2026-12-18T10:00:12.000Z',
    relativeTimestamp: 12,
    platform: 'google-meet',
    isFinal: true
  },
  {
    id: 'e2',
    meetingId: 'sess_1',
    speaker: 'Sarah',
    text: 'I will share the updated design.',
    timestamp: '2026-12-18T10:00:18.000Z',
    relativeTimestamp: 18,
    platform: 'google-meet',
    isFinal: true
  },
  {
    id: 'e3',
    meetingId: 'sess_1',
    speaker: null,
    text: 'Captioning briefly lost the speaker label here.',
    timestamp: '2026-12-18T10:00:40.000Z',
    relativeTimestamp: 40,
    platform: 'google-meet',
    isFinal: true
  }
];

test('buildTxt produces a readable transcript with timestamps and speaker names', async () => {
  const { buildTxt } = await import('../utils/export-manager.js');
  const txt = buildTxt(fixtureSession, fixtureEntries);

  assert.match(txt, /Meeting: Project Discussion/);
  assert.match(txt, /Platform: Google Meet/);
  assert.match(txt, /\[00:00:12\] John Doe:/);
  assert.match(txt, /We need to finalize the architecture\./);
  assert.match(txt, /\[00:00:40\] Unknown speaker:/);
});

test('buildJson preserves full structured data including metadata and original entries', async () => {
  const { buildJson } = await import('../utils/export-manager.js');
  const parsed = JSON.parse(buildJson(fixtureSession, fixtureEntries));

  assert.equal(parsed.meeting.id, 'sess_1');
  assert.equal(parsed.meeting.platform, 'google-meet');
  assert.equal(parsed.entries.length, 3);
  assert.equal(parsed.entries[0].text, fixtureEntries[0].text);
  assert.equal(parsed.entries[2].speaker, null);
});

test('buildSrt derives subtitle end times from the next caption start', async () => {
  const { buildSrt } = await import('../utils/export-manager.js');
  const srt = buildSrt(fixtureSession, fixtureEntries);

  assert.match(srt, /^1\n00:00:12,000 --> 00:00:18,000\nJohn Doe: We need to finalize the architecture\./m);
  assert.match(srt, /00:00:18,000 --> 00:00:25,000\nSarah: I will share the updated design\./);
  // Last entry has no "next" caption, so it falls back to a fixed duration.
  assert.match(srt, /00:00:40,000 --> 00:00:44,000\nCaptioning briefly lost the speaker label here\./);
});

test('buildFilenameBase sanitizes the title and includes the meeting date', async () => {
  const { buildFilenameBase } = await import('../utils/export-manager.js');
  const base = buildFilenameBase(fixtureSession);
  // Date/time rendering is in the local timezone of the machine running the
  // export, so only the structure is asserted here (not an exact calendar day).
  assert.match(base, /^Project_Discussion_\d{4}-\d{2}-\d{2}_\d{4}$/);
});
