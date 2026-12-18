const test = require('node:test');
const assert = require('node:assert/strict');
const { Deduplication } = require('../content/core/deduplication.js');

test('growing interim captions update the same entry without losing words', () => {
  const dedup = new Deduplication();
  const r1 = dedup.processEvent({ streamId: 's1', speaker: 'Alice', text: 'We should' });
  const r2 = dedup.processEvent({ streamId: 's1', speaker: 'Alice', text: 'We should complete' });
  const r3 = dedup.processEvent({ streamId: 's1', speaker: 'Alice', text: 'We should complete the deployment by Friday.' });

  assert.equal(r1.entry.id, r2.entry.id, 'same stream should reuse the same entry id while growing');
  assert.equal(r2.entry.id, r3.entry.id);
  assert.equal(r3.entry.text, 'We should complete the deployment by Friday.');
});

test('a new sentence on the same DOM slot finalizes the old entry and starts a new one', () => {
  const dedup = new Deduplication();
  const r1 = dedup.processEvent({ streamId: 's1', speaker: 'Alice', text: 'First sentence is done.' });
  const r2 = dedup.processEvent({ streamId: 's1', speaker: 'Alice', text: 'Totally unrelated second sentence.' });

  assert.equal(r2.action, 'finalize-and-new');
  assert.equal(r2.finalizedEntry.text, 'First sentence is done.');
  assert.equal(r2.finalizedEntry.isFinal, true);
  assert.notEqual(r2.entry.id, r1.entry.id, 'the new sentence must be a distinct entry, not overwrite the old one');
  assert.equal(r2.entry.text, 'Totally unrelated second sentence.');
});

test('a speaker change on the same stream finalizes the previous speaker line', () => {
  const dedup = new Deduplication();
  const r1 = dedup.processEvent({ streamId: 's1', speaker: 'Alice', text: 'I agree with that.' });
  const r2 = dedup.processEvent({ streamId: 's1', speaker: 'Bob', text: 'Let us move on.' });

  assert.equal(r2.finalizedEntry.speaker, 'Alice');
  assert.equal(r2.entry.speaker, 'Bob');
  assert.notEqual(r1.entry.id, r2.entry.id);
});

test('two concurrent speaker streams never mix text', () => {
  const dedup = new Deduplication();
  const a1 = dedup.processEvent({ streamId: 'lineA', speaker: 'Alice', text: 'Alice is speaking' });
  const b1 = dedup.processEvent({ streamId: 'lineB', speaker: 'Bob', text: 'Bob is speaking' });
  const a2 = dedup.processEvent({ streamId: 'lineA', speaker: 'Alice', text: 'Alice is speaking more' });

  assert.equal(a2.entry.id, a1.entry.id);
  assert.notEqual(a1.entry.id, b1.entry.id);
  assert.equal(b1.entry.text, 'Bob is speaking');
});

test('duplicate mutation firing twice with identical text is not stored twice', () => {
  const dedup = new Deduplication();
  dedup.processEvent({ streamId: 's1', speaker: 'Alice', text: 'Same line finalized.', isFinalHint: true });
  const dup = dedup.processEvent({ streamId: 's2', speaker: 'Alice', text: 'Same line finalized.', isFinalHint: true });

  assert.equal(dup.action, 'duplicate-ignored');
});

test('legitimate repeated speech across distinct, intentional events is preserved when not in the duplicate window', () => {
  const dedup = new Deduplication();
  dedup.processEvent({ streamId: 's1', speaker: 'Alice', text: 'Please repeat after me.', isFinalHint: true });
  // Manually age out the duplicate-suppression window to simulate real repeated speech minutes later.
  dedup.lastFinalized.get('s:Alice').at -= 10000;
  const second = dedup.processEvent({ streamId: 's2', speaker: 'Alice', text: 'Please repeat after me.', isFinalHint: true });

  assert.equal(second.action, 'new');
  assert.equal(second.entry.text, 'Please repeat after me.');
});

test('explicit stream end finalizes the pending entry', () => {
  const dedup = new Deduplication();
  dedup.processEvent({ streamId: 's1', speaker: 'Alice', text: 'Trailing off' });
  const finalized = dedup.finalizeStream('s1');
  assert.equal(finalized.text, 'Trailing off');
  assert.equal(finalized.isFinal, true);
});

test('flushStale finalizes a quiet stream once it exceeds the max age', () => {
  const dedup = new Deduplication();
  dedup.processEvent({ streamId: 's1', speaker: 'Alice', text: 'Going quiet now' });
  const finalized = dedup.flushStale(0); // force immediate staleness for a deterministic test
  assert.equal(finalized.length, 1);
  assert.equal(finalized[0].text, 'Going quiet now');
});

test('dropStream discards a pending stream without emitting it as an entry', () => {
  // Models the Google Meet adapter case: a sentence just completed and was
  // emitted via its own one-shot stream id, so the stale partial fragment
  // that used to be pending under the line's stream id must disappear
  // silently rather than surface later as a duplicate/garbled entry.
  const dedup = new Deduplication();
  dedup.processEvent({ streamId: 'line1', speaker: 'Alice', text: 'partial fragment' });
  dedup.dropStream('line1');

  const finalized = dedup.flushAll();
  assert.equal(finalized.length, 0, 'the dropped stream must not resurface via flushAll');

  // The stream id is free to be reused for a fresh, unrelated entry.
  const next = dedup.processEvent({ streamId: 'line1', speaker: 'Alice', text: 'next sentence starting' });
  assert.equal(next.action, 'new');
});

test('flushAll finalizes every pending stream (used on stop capture)', () => {
  const dedup = new Deduplication();
  dedup.processEvent({ streamId: 's1', speaker: 'Alice', text: 'line one' });
  dedup.processEvent({ streamId: 's2', speaker: 'Bob', text: 'line two' });
  const finalized = dedup.flushAll();
  assert.equal(finalized.length, 2);
});
