const test = require('node:test');
const assert = require('node:assert/strict');

// google-meet.js expects window.MTR.{BaseAdapter,Logger,CaptionParser} to
// already exist (it destructures them at module-load time, same as it would
// after logger.js/base-adapter.js/caption-parser.js load first in the
// browser). Stub the minimum needed to load the module and exercise its
// pure, DOM-free sentence-splitting logic.
globalThis.MTR = {
  BaseAdapter: class {},
  Logger: { info() {}, warn() {}, debug() {}, error() {} },
  CaptionParser: { looksLikeName: () => false }
};
const { splitComplete } = require('../content/adapters/google-meet.js');

test('splitComplete separates every terminated sentence and keeps the trailing fragment', () => {
  const { complete, trailing } = splitComplete('Hello there! Can start the update meeting. What is next');
  assert.deepEqual(complete, ['Hello there!', 'Can start the update meeting.']);
  assert.equal(trailing, 'What is next');
});

test('splitComplete returns no trailing fragment when the buffer ends on punctuation', () => {
  // Matches the live Meet dump: a rolling buffer of several already-complete
  // sentences with nothing left in progress.
  const text = 'Hello, how are you doing? Hello there! Can start the update meeting. Hello! Hello there! What is the update for the latest tasks? ';
  const { complete, trailing } = splitComplete(text);
  assert.deepEqual(complete, [
    'Hello, how are you doing?',
    'Hello there!',
    'Can start the update meeting.',
    'Hello!',
    'Hello there!',
    'What is the update for the latest tasks?'
  ]);
  assert.equal(trailing, '');
});

test('splitComplete treats a purely interim fragment (no punctuation yet) as entirely trailing', () => {
  const { complete, trailing } = splitComplete('We should complete the deployment');
  assert.deepEqual(complete, []);
  assert.equal(trailing, 'We should complete the deployment');
});

test('splitComplete never drops characters: complete + trailing reconstructs all sentence content', () => {
  const text = 'First one. Second one! Third in progress';
  const { complete, trailing } = splitComplete(text);
  const rebuilt = [...complete, trailing].join(' ');
  assert.equal(rebuilt, 'First one. Second one! Third in progress');
});
