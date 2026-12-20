// Representative raw-caption-event sequences for the merge-preview tool.
// Each `events` array is what a platform adapter would have emitted to the
// merging engine, in order; `atMs` is milliseconds from an arbitrary t0.
// These are the same sequences exercised by tests/deduplication.test.js —
// kept here separately so they can also be run interactively via
// `node tests/merge-preview.js` and because the task specifically asked for
// a before/after demonstration, not just pass/fail assertions.

const t0 = 1_700_000_000_000;

const scenarios = [
  {
    name: 'A. Progressive updates',
    events: [
      { speaker: null, text: 'We should discuss', atMs: t0 },
      { speaker: null, text: 'We should discuss the new architecture', atMs: t0 + 500 },
      { speaker: null, text: 'We should discuss the new architecture tomorrow.', atMs: t0 + 1000 }
    ]
  },
  {
    name: 'B. Incremental additions (disjoint fragments)',
    events: [
      { speaker: 'John', text: 'The deployment is', atMs: t0 },
      { speaker: 'John', text: 'scheduled for', atMs: t0 + 800 },
      { speaker: 'John', text: 'next Monday.', atMs: t0 + 1600 }
    ]
  },
  {
    name: 'C. Independent sentences',
    events: [
      { speaker: 'Sarah', text: 'Good morning, everyone.', atMs: t0 },
      { speaker: 'Sarah', text: "Let's begin the meeting.", atMs: t0 + 1000 },
      { speaker: 'Sarah', text: 'I have shared the project document.', atMs: t0 + 2000 }
    ]
  },
  {
    name: 'D. Speaker changes',
    events: [
      { speaker: 'John', text: 'We need to complete the deployment.', atMs: t0 },
      { speaker: 'Sarah', text: 'I agree with that.', atMs: t0 + 800 }
    ]
  },
  {
    name: 'E. Caption corrections',
    events: [
      { speaker: null, text: 'We will deploy it on Thursday.', atMs: t0 },
      { speaker: null, text: 'We will deploy it on Friday.', atMs: t0 + 400 }
    ]
  },
  {
    name: 'F. Repeated words (genuine repetition preserved)',
    events: [{ speaker: 'Alice', text: 'I think, I think we should reconsider.', atMs: t0 }]
  },
  {
    name: 'G. Sentence boundaries (comma does not end a sentence)',
    events: [
      { speaker: 'Dana', text: 'The project is ready,', atMs: t0 },
      { speaker: 'Dana', text: 'but we still need approval.', atMs: t0 + 700 },
      { speaker: 'Dana', text: 'Once approval arrives, we can proceed.', atMs: t0 + 1500 }
    ]
  },
  {
    name: 'Real Google Meet DOM sample (verified live, 2026-12-18): rolling multi-sentence buffer',
    events: [
      {
        speaker: 'Pranav',
        text:
          'Hello, how are you doing? Hello there! Can start the update meeting. Hello! Hello there! What is the update for the latest tasks? ',
        atMs: t0
      },
      // The buffer then slid: Meet dropped the earliest sentences from the
      // front of the same DOM element and appended a new trailing clause.
      { speaker: 'Pranav', text: 'What is the update for the latest tasks? I have some updates for the team.', atMs: t0 + 2000 }
    ]
  },
  {
    name: 'Duplicate DOM mutation (same text fires twice)',
    events: [
      { speaker: null, text: 'Hello there, how are you?', atMs: t0 },
      { speaker: null, text: 'Hello there, how are you?', atMs: t0 + 50 }
    ]
  }
];

module.exports = { scenarios };
