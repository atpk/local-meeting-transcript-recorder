(function (global) {
  /**
   * Shared text/speaker heuristics used by multiple adapters. Platform-
   * specific DOM selectors stay in each adapter; only the generic parsing
   * logic (does this short string look like a person's name? does this line
   * follow a "Speaker: text" convention?) lives here.
   */
  function looksLikeName(s) {
    if (!s || s.length > 48) return false;
    if (/[.!?]$/.test(s)) return false;
    const words = s.trim().split(/\s+/);
    if (words.length > 5) return false;
    return /^[A-Za-z][A-Za-z.'’\-\s]*$/.test(s);
  }

  /** Splits a single line of the form "Speaker Name: caption text". */
  function splitSpeakerPrefix(text) {
    const match = text.match(/^([A-Za-z][A-Za-z.'’\-\s]{1,40}):\s*(.+)$/);
    if (match && looksLikeName(match[1])) {
      return { speaker: match[1].trim(), text: match[2].trim() };
    }
    return { speaker: null, text };
  }

  global.MTR = global.MTR || {};
  global.MTR.CaptionParser = { looksLikeName, splitSpeakerPrefix };
})(typeof window !== 'undefined' ? window : globalThis);
