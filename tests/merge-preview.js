#!/usr/bin/env node
// Testing utility: run any raw-caption-event sequence through the merging
// engine and inspect the before/after. Usage:
//
//   node tests/merge-preview.js                  # run the bundled demo scenarios
//   node tests/merge-preview.js path/to/events.json   # run a custom sequence
//
// A custom JSON file is an array of events, each:
//   { "speaker": "John" | null, "text": "...", "atMs": 0, "isFinalHint": false }
// `atMs` (or `timestamp`) values just need to be non-decreasing numbers —
// they don't have to be real wall-clock time.
//
// This does not read or modify your actual meeting history in IndexedDB; it
// only operates on the event sequence you give it.

const fs = require('fs');
const { Deduplication } = require('../content/core/deduplication.js');

function runPreview(events, options) {
  const dedup = new Deduplication(options);
  const upserts = [];
  const finalized = [];

  for (const e of events) {
    const timestamp = e.timestamp != null ? e.timestamp : e.atMs != null ? e.atMs : 0;
    const { upserts: u, finalized: f } = dedup.processEvent({
      streamId: e.streamId || 'line1',
      speaker: e.speaker !== undefined ? e.speaker : null,
      text: e.text,
      isFinalHint: !!e.isFinalHint,
      timestamp
    });
    upserts.push(...u);
    finalized.push(...f);
  }

  const lastTs = events.length ? (events[events.length - 1].timestamp ?? events[events.length - 1].atMs ?? 0) : 0;
  const { finalized: flushed } = dedup.flushAll(lastTs + 1);
  finalized.push(...flushed);

  // Mirror real storage semantics: an entry id can be written more than once
  // (growing partials, or a correction reusing the original id) — the
  // consolidated view keeps the latest text per id, in first-seen order.
  const byId = new Map();
  const order = [];
  for (const e of finalized) {
    if (!byId.has(e.id)) order.push(e.id);
    byId.set(e.id, e);
  }
  const consolidated = order.map((id) => byId.get(id));
  return { raw: events, consolidated, allEmissions: finalized };
}

function printReport(name, events, options) {
  const { raw, consolidated } = runPreview(events, options);
  console.log(`\n=== ${name} ===`);
  console.log('-- BEFORE: raw captured fragments, in the order the DOM reported them --');
  raw.forEach((e, i) => {
    const speaker = e.speaker ? e.speaker : '(no speaker)';
    console.log(`  ${i + 1}. [${speaker}] "${e.text}"`);
  });
  console.log('-- AFTER: consolidated transcript --');
  if (!consolidated.length) {
    console.log('  (nothing finalized)');
  } else {
    consolidated.forEach((e) => {
      const speaker = e.speaker ? e.speaker : 'Unknown speaker';
      console.log(`  [${speaker}] "${e.text}"`);
    });
  }
  console.log(`-- ${raw.length} raw fragment(s) -> ${consolidated.length} transcript entr${consolidated.length === 1 ? 'y' : 'ies'} --`);
}

function main() {
  const filePath = process.argv[2];
  if (filePath) {
    const events = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    printReport(filePath, events);
    return;
  }
  const { scenarios } = require('./fixtures/demo-scenarios.js');
  scenarios.forEach(({ name, events, options }) => printReport(name, events, options));
}

module.exports = { runPreview, printReport };

if (require.main === module) {
  main();
}
