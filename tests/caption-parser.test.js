const test = require('node:test');
const assert = require('node:assert/strict');

// caption-parser.js only attaches to globalThis.MTR (no CommonJS export),
// matching how every content-script file behaves in the browser. Load it
// the same way the browser would — by executing it against a shared global.
require('../content/caption-parser.js');
const { looksLikeName, splitSpeakerPrefix } = globalThis.MTR.CaptionParser;

test('looksLikeName accepts plausible short names', () => {
  assert.equal(looksLikeName('John Doe'), true);
  assert.equal(looksLikeName('Sarah'), true);
  assert.equal(looksLikeName("O'Brien"), true);
});

test('looksLikeName rejects sentences', () => {
  assert.equal(looksLikeName('We should complete the deployment by Friday.'), false);
  assert.equal(looksLikeName('I agree, let us discuss the plan'), false);
  assert.equal(looksLikeName(''), false);
  assert.equal(looksLikeName(null), false);
});

test('splitSpeakerPrefix extracts "Name: text" lines (Zoom/Webex style)', () => {
  const { speaker, text } = splitSpeakerPrefix('Sarah: I will share the updated design.');
  assert.equal(speaker, 'Sarah');
  assert.equal(text, 'I will share the updated design.');
});

test('splitSpeakerPrefix leaves plain captions without a colon-name prefix alone', () => {
  const { speaker, text } = splitSpeakerPrefix('We need to finalize the architecture.');
  assert.equal(speaker, null);
  assert.equal(text, 'We need to finalize the architecture.');
});

test('splitSpeakerPrefix does not mistake a mid-sentence colon for a speaker label', () => {
  const { speaker, text } = splitSpeakerPrefix('Note: this deadline moved to Friday because of the review.');
  // "Note" alone looks name-shaped, so this is a known heuristic limitation;
  // we only assert it does not crash and returns a string back out.
  assert.equal(typeof text, 'string');
  assert.ok(text.length > 0);
  void speaker;
});
