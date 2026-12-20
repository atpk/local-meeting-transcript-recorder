const test = require('node:test');
const assert = require('node:assert/strict');
const { Deduplication, normalize, tokenize, splitComplete, overlapTailWords, isLikelyCorrection } = require('../content/core/deduplication.js');

// Small helper: feed a sequence of {speaker, text, atMs, isFinalHint} events
// (atMs = ms offset from an arbitrary t0) through a fresh engine and collect
// every upserted/finalized entry in order, the way caption-observer.js does.
function run(events, options) {
  const dedup = new Deduplication(options);
  const upserts = [];
  const finalized = [];
  const t0 = 1_700_000_000_000;
  for (const e of events) {
    const { upserts: u, finalized: f } = dedup.processEvent({
      streamId: e.streamId || 'line1',
      speaker: e.speaker !== undefined ? e.speaker : null,
      text: e.text,
      isFinalHint: !!e.isFinalHint,
      timestamp: t0 + (e.atMs || 0)
    });
    upserts.push(...u);
    finalized.push(...f);
  }

  // Mirror real storage (transcript-repository upserts entries by id, so a
  // correction that reuses an id overwrites the earlier value): collapse
  // `finalized` to one row per id, keeping the latest text, in first-seen order.
  const byId = new Map();
  const order = [];
  for (const e of finalized) {
    if (!byId.has(e.id)) order.push(e.id);
    byId.set(e.id, e);
  }
  const finalEntries = order.map((id) => byId.get(id));
  return { dedup, upserts, finalized, finalEntries, finalTexts: finalEntries.map((e) => e.text) };
}

// --- A. Progressive updates -------------------------------------------------

test('A: progressive prefix-growing updates consolidate into one final entry', () => {
  const { finalTexts, finalized } = run([
    { text: 'We should discuss', atMs: 0 },
    { text: 'We should discuss the new architecture', atMs: 500 },
    { text: 'We should discuss the new architecture tomorrow.', atMs: 1000 }
  ]);
  assert.deepEqual(finalTexts, ['We should discuss the new architecture tomorrow.']);
  assert.equal(finalized[0].isFinal, true);
});

// --- B. Incremental additions (disjoint fragments) --------------------------

test('B: disjoint same-speaker fragments within the append window are joined', () => {
  const { finalTexts } = run([
    { speaker: 'John', text: 'The deployment is', atMs: 0 },
    { speaker: 'John', text: 'scheduled for', atMs: 800 },
    { speaker: 'John', text: 'next Monday.', atMs: 1600 }
  ]);
  assert.deepEqual(finalTexts, ['The deployment is scheduled for next Monday.']);
});

// --- C. Independent sentences ------------------------------------------------

test('C: independent complete sentences stay as separate entries', () => {
  const { finalTexts } = run([
    { speaker: 'Sarah', text: 'Good morning, everyone.', atMs: 0 },
    { speaker: 'Sarah', text: "Let's begin the meeting.", atMs: 1000 },
    { speaker: 'Sarah', text: 'I have shared the project document.', atMs: 2000 }
  ]);
  assert.deepEqual(finalTexts, ['Good morning, everyone.', "Let's begin the meeting.", 'I have shared the project document.']);
});

// --- D. Speaker changes -------------------------------------------------------

test('D: a speaker change never merges into the other speaker\'s entry', () => {
  const { finalized } = run([
    { streamId: 'line1', speaker: 'John', text: 'We need to complete the deployment', atMs: 0 },
    { streamId: 'line1', speaker: 'Sarah', text: 'I agree with that.', atMs: 500 },
    { streamId: 'line1', speaker: 'Sarah', text: '', atMs: 1000 } // Sarah's line eventually clears
  ]);
  // John's unfinished fragment is preserved (not discarded) when Sarah interrupts.
  assert.equal(finalized.length, 2);
  assert.equal(finalized[0].speaker, 'John');
  assert.equal(finalized[0].text, 'We need to complete the deployment');
  assert.equal(finalized[1].speaker, 'Sarah');
  assert.equal(finalized[1].text, 'I agree with that.');
});

// --- E. Caption corrections ---------------------------------------------------

test('E: a near-identical revision replaces the earlier provisional text', () => {
  const { finalTexts, finalEntries } = run([
    { text: 'We will deploy it on Thursday.', atMs: 0 },
    { text: 'We will deploy it on Friday.', atMs: 400 }
  ]);
  assert.deepEqual(finalTexts, ['We will deploy it on Friday.']);
  assert.equal(finalEntries.length, 1, 'the corrected entry replaces the provisional one in storage (same id), not appended alongside it');
});

// --- F. Repeated words --------------------------------------------------------

test('F: progressive repeats consolidate, but a genuine repeated phrase in the text is preserved verbatim', () => {
  const { finalTexts } = run([
    { speaker: 'Alice', text: 'I think we should', atMs: 0 },
    { speaker: 'Alice', text: 'I think we should', atMs: 300 }, // identical re-fire, no-op
    { speaker: 'Alice', text: 'I think we should probably reconsider.', atMs: 900 }
  ]);
  assert.deepEqual(finalTexts, ['I think we should probably reconsider.']);

  const second = run([{ speaker: 'Alice', text: 'I think, I think we should reconsider.', atMs: 0 }]);
  assert.deepEqual(second.finalTexts, ['I think, I think we should reconsider.']);
});

// --- G. Sentence boundaries ----------------------------------------------------

test('G: a comma does not end a sentence; merging continues until terminal punctuation', () => {
  const { finalTexts } = run([
    { speaker: 'Dana', text: 'The project is ready,', atMs: 0 },
    { speaker: 'Dana', text: 'but we still need approval.', atMs: 700 },
    { speaker: 'Dana', text: 'Once approval arrives, we can proceed.', atMs: 1500 }
  ]);
  assert.deepEqual(finalTexts, ['The project is ready, but we still need approval.', 'Once approval arrives, we can proceed.']);
});

// --- Duplicate DOM mutations ---------------------------------------------------

test('duplicate mutation: the exact same raw text firing twice is a no-op, not a second entry', () => {
  const { finalTexts } = run([
    { text: 'Hello there, how are you?', atMs: 0 },
    { text: 'Hello there, how are you?', atMs: 50 },
    { text: 'Hello there, how are you?', atMs: 100 }
  ]);
  assert.deepEqual(finalTexts, ['Hello there, how are you?']);
});

test('duplicate mutation across two DOM slots within the short window is suppressed', () => {
  const { finalTexts } = run([
    { streamId: 'lineA', speaker: 'Alice', text: 'Same line finalized.', isFinalHint: true, atMs: 0 },
    { streamId: 'lineB', speaker: 'Alice', text: 'Same line finalized.', isFinalHint: true, atMs: 100 }
  ]);
  assert.deepEqual(finalTexts, ['Same line finalized.']);
});

// --- Missing speaker information ----------------------------------------------

test('missing speaker: conservative merging still joins a quick, obviously-continuing fragment', () => {
  const { finalTexts } = run([
    { speaker: null, text: 'The deployment is', atMs: 0 },
    { speaker: null, text: 'scheduled for Monday.', atMs: 500 }
  ]);
  assert.deepEqual(finalTexts, ['The deployment is scheduled for Monday.']);
});

test('missing speaker: a gap too long to safely assume continuation keeps fragments separate', () => {
  const { dedup, finalized } = run([
    { speaker: null, text: 'The deployment is', atMs: 0 },
    { speaker: null, text: 'a completely different remark', atMs: 3000 } // beyond the no-speaker append window
  ]);
  // The first fragment is finalized immediately once the unrelated second one
  // arrives; the second is still open (no terminal punctuation) until capture
  // stops or it goes stale, same as it would be live.
  assert.equal(finalized.length, 1);
  assert.equal(finalized[0].text, 'The deployment is');
  const { finalized: flushed } = dedup.flushAll(3100);
  assert.equal(flushed[0].text, 'a completely different remark');
});

// --- Genuine repeated sentences ------------------------------------------------

test('a genuinely repeated sentence minutes apart is preserved twice, not deduplicated away', () => {
  const dedup = new Deduplication();
  const t0 = 1_700_000_000_000;
  const first = dedup.processEvent({ streamId: 's1', speaker: 'Alice', text: 'Please repeat after me.', isFinalHint: true, timestamp: t0 });
  const second = dedup.processEvent({
    streamId: 's2',
    speaker: 'Alice',
    text: 'Please repeat after me.',
    isFinalHint: true,
    timestamp: t0 + 5 * 60 * 1000 // 5 minutes later, well outside the duplicate window
  });
  assert.equal(first.finalized.length, 1);
  assert.equal(second.finalized.length, 1);
});

// --- Multiple sentences in one caption (real Meet rolling-buffer behavior) ----

test('multiple complete sentences revealed in a single caption update each become their own entry', () => {
  // Matches a live Google Meet dump: one caption element held several
  // already-complete sentences from a rolling buffer in a single update.
  const text =
    'Hello, how are you doing? Hello there! Can start the update meeting. Hello! Hello there! What is the update for the latest tasks? ';
  const { finalTexts } = run([{ speaker: 'Pranav', text, atMs: 0 }]);
  assert.deepEqual(finalTexts, [
    'Hello, how are you doing?',
    'Hello there!',
    'Can start the update meeting.',
    'Hello!',
    'Hello there!',
    'What is the update for the latest tasks?'
  ]);
});

// --- Punctuation and sentence boundaries ---------------------------------------

test('splitComplete separates terminated sentences and keeps the trailing fragment, losing no characters', () => {
  const { complete, trailing } = splitComplete('First one. Second one! Third in progress');
  assert.deepEqual(complete, ['First one.', 'Second one!']);
  assert.equal(trailing, 'Third in progress');
  assert.equal([...complete, trailing].join(' '), 'First one. Second one! Third in progress');
});

// --- Long pauses ----------------------------------------------------------------

test('long pauses: a same-speaker fragment arriving after the append window starts a new entry', () => {
  const { dedup, finalized } = run(
    [
      { speaker: 'John', text: 'So about the roadmap', atMs: 0 },
      { speaker: 'John', text: 'anyway, separately', atMs: 10000 } // 10s later, well past the default 4s window
    ],
    { appendGapMs: 4000 }
  );
  assert.equal(finalized.length, 1);
  assert.equal(finalized[0].text, 'So about the roadmap');
  const { finalized: flushed } = dedup.flushAll(10100);
  assert.equal(flushed[0].text, 'anyway, separately');
});

test('a pause shorter than the append window does not by itself force completion', () => {
  const { finalTexts, upserts } = run([
    { speaker: 'John', text: 'The deployment is', atMs: 0 },
    { speaker: 'John', text: 'scheduled for next Monday.', atMs: 3000 } // within the 4s window
  ]);
  assert.deepEqual(finalTexts, ['The deployment is scheduled for next Monday.']);
  assert.ok(upserts.some((e) => e.text === 'The deployment is'), 'the live partial should have been visible while pending');
});

// --- Overlapping caption fragments (sliding-window buffer) ----------------------

test('overlapTailWords finds a sliding-window relationship and returns only the genuinely new words', () => {
  const prev = 'What is the update for the latest tasks?';
  const next = 'What is the update for the latest tasks? I have some updates for the team.';
  const tail = overlapTailWords(prev, next);
  assert.deepEqual(tail, ['I', 'have', 'some', 'updates', 'for', 'the', 'team.']);
});

test('overlapTailWords requires at least two overlapping words to avoid coincidental matches', () => {
  assert.equal(overlapTailWords('I saw the cat', 'the dog ran away'), null);
});

test('a sliding caption window (old content dropped from the front) does not lose the dropped sentence', () => {
  const { finalTexts } = run([
    {
      speaker: 'Pranav',
      text: 'Hello, how are you doing? Hello there! Can start the update meeting. Hello! Hello there! What is the update for the latest tasks? ',
      atMs: 0
    },
    // The buffer slid: the earliest sentences are gone, a new trailing clause was added.
    { speaker: 'Pranav', text: 'What is the update for the latest tasks? I have some updates.', atMs: 1000 }
  ]);
  assert.deepEqual(finalTexts, [
    'Hello, how are you doing?',
    'Hello there!',
    'Can start the update meeting.',
    'Hello!',
    'Hello there!',
    'What is the update for the latest tasks?',
    'I have some updates.'
  ]);
});

// --- Empty captions ---------------------------------------------------------------

test('empty or whitespace-only captions are ignored without creating an entry or throwing', () => {
  const dedup = new Deduplication();
  const r1 = dedup.processEvent({ streamId: 's1', speaker: 'Alice', text: '', timestamp: 1 });
  const r2 = dedup.processEvent({ streamId: 's1', speaker: 'Alice', text: '   ', timestamp: 2 });
  assert.deepEqual(r1, { upserts: [], finalized: [] });
  assert.deepEqual(r2, { upserts: [], finalized: [] });
});

// --- Unicode and multilingual captions ---------------------------------------------

test('unicode text with no ASCII sentence terminator stays open (documented limitation) without losing characters', () => {
  // The sentence splitter only recognizes ASCII . ! ? — CJK punctuation (、。！？)
  // isn't matched, so growth keeps extending the open fragment indefinitely
  // until something else closes it (stop-capture, stream end, stale flush).
  // The important property verified here: nothing is lost or corrupted while
  // that happens, across multi-byte character growth.
  const dedup = new Deduplication();
  dedup.processEvent({ streamId: 's1', speaker: 'Mei', text: '你好，大家好', timestamp: 0 });
  const r2 = dedup.processEvent({ streamId: 's1', speaker: 'Mei', text: '你好，大家好，欢迎参加会议', timestamp: 500 });
  assert.equal(r2.upserts[0].text, '你好，大家好，欢迎参加会议');

  const { finalized } = dedup.finalizeStream('s1', 600);
  assert.equal(finalized.length, 1);
  assert.equal(finalized[0].text, '你好，大家好，欢迎参加会议');
});

test('mixed-language text with an ASCII terminator is still recognized as a complete sentence', () => {
  const { finalTexts } = run([{ speaker: 'Mei', text: '你好，大家好，欢迎参加会议 and welcome!', atMs: 0 }]);
  assert.deepEqual(finalTexts, ['你好，大家好，欢迎参加会议 and welcome!']);
});

test('emoji and accented characters survive normalization and tokenization untouched', () => {
  assert.equal(normalize('Café résumé 👍  done.'), 'Café résumé 👍 done.');
  assert.deepEqual(tokenize('Café, résumé — done!'), ['café', 'résumé', '—', 'done']);
});

// --- isLikelyCorrection direct checks -----------------------------------------

test('isLikelyCorrection recognizes a same-shape revision but not a prefix extension', () => {
  assert.equal(isLikelyCorrection('We will deploy it on Thursday.', 'We will deploy it on Friday.'), true);
  assert.equal(isLikelyCorrection('We should discuss', 'We should discuss the plan'), false, 'a prefix extension is growth, not a correction');
  assert.equal(isLikelyCorrection('Good morning everyone', 'Completely unrelated remark here'), false);
});

// --- dropStream / explicit stream lifecycle ------------------------------------

test('dropStream discards pending text without emitting it, and frees the stream id for reuse', () => {
  const dedup = new Deduplication();
  dedup.processEvent({ streamId: 'line1', speaker: 'Alice', text: 'partial fragment', timestamp: 0 });
  dedup.dropStream('line1');
  const { finalized } = dedup.flushAll(1);
  assert.equal(finalized.length, 0);

  const next = dedup.processEvent({ streamId: 'line1', speaker: 'Alice', text: 'next sentence starting', timestamp: 10 });
  assert.equal(next.upserts[0].text, 'next sentence starting');
});

test('finalizeStream finalizes an explicit end-of-stream signal (e.g. DOM element removed)', () => {
  const dedup = new Deduplication();
  dedup.processEvent({ streamId: 's1', speaker: 'Alice', text: 'Trailing off', timestamp: 0 });
  const { finalized } = dedup.finalizeStream('s1', 100);
  assert.equal(finalized[0].text, 'Trailing off');
  assert.equal(finalized[0].isFinal, true);
});

// --- Meeting stop and finalization ----------------------------------------------

test('flushAll finalizes every pending stream across multiple concurrent speakers (used on stop capture)', () => {
  const dedup = new Deduplication();
  dedup.processEvent({ streamId: 's1', speaker: 'Alice', text: 'line one', timestamp: 0 });
  dedup.processEvent({ streamId: 's2', speaker: 'Bob', text: 'line two', timestamp: 0 });
  const { finalized } = dedup.flushAll(1000);
  assert.equal(finalized.length, 2);
  assert.deepEqual(finalized.map((e) => e.speaker).sort(), ['Alice', 'Bob']);
});

test('flushStale finalizes only streams quiet past the threshold, leaving active ones alone', () => {
  const dedup = new Deduplication({ staleMs: 2000 });
  dedup.processEvent({ streamId: 'quiet', speaker: 'Alice', text: 'going quiet', timestamp: 0 });
  dedup.processEvent({ streamId: 'active', speaker: 'Bob', text: 'still going', timestamp: 1900 });
  const { finalized } = dedup.flushStale(undefined, 2100); // quiet stream is 2100ms old, active is 200ms old
  assert.equal(finalized.length, 1);
  assert.equal(finalized[0].text, 'going quiet');
});

// --- Timestamp preservation (requirement: use first fragment's timestamp) -----

test('a consolidated entry carries the first fragment\'s timestamp, not the last', () => {
  const dedup = new Deduplication();
  const t0 = 1_700_000_000_000;
  dedup.processEvent({ streamId: 's1', speaker: 'John', text: 'We need to', timestamp: t0 });
  dedup.processEvent({ streamId: 's1', speaker: 'John', text: 'We need to complete', timestamp: t0 + 1000 });
  const { finalized } = dedup.processEvent({
    streamId: 's1',
    speaker: 'John',
    text: 'We need to complete the deployment.',
    timestamp: t0 + 2000
  });
  assert.equal(finalized[0].createdAt, t0, 'createdAt should be when the fragment first appeared');
  assert.equal(finalized[0].updatedAt, t0 + 2000);
});
