(function (global) {
  const STALE_MS = 2500; // a stream with no update for this long is treated as finalized
  const DUPLICATE_WINDOW_MS = 800; // guards against double-fired mutations, not real repeats

  function normalize(text) {
    return (text || '').replace(/\s+/g, ' ').trim();
  }

  function isContinuation(prev, next) {
    if (!prev) return true;
    if (next === prev) return true;
    // Growing interim text: platform appended more words to the same line.
    if (next.startsWith(prev)) return true;
    // Minor trailing punctuation/word correction (interim re-guess of the tail).
    if (prev.startsWith(next) && next.length > prev.length * 0.6) return true;
    return false;
  }

  let idCounter = 0;
  function generateId() {
    idCounter += 1;
    return `cap_${Date.now()}_${idCounter}_${Math.random().toString(36).slice(2, 8)}`;
  }

  /**
   * Turns a raw stream of DOM-sourced caption events (which frequently mutate
   * the same element in place) into a clean sequence of transcript entries:
   * growing interim text updates the same entry; a genuinely new sentence on
   * the same DOM slot finalizes the old entry and starts a new one; stale
   * streams are finalized on a timer so disappearing elements aren't lost.
   */
  class Deduplication {
    constructor() {
      this.streams = new Map(); // streamId -> stream state
      this.lastFinalized = new Map(); // speakerKey -> { text, at }
    }

    _speakerKey(speaker) {
      return speaker ? `s:${speaker}` : 's:__unknown__';
    }

    _isRecentDuplicate(speaker, text, now) {
      const key = this._speakerKey(speaker);
      const prev = this.lastFinalized.get(key);
      if (!prev) return false;
      return prev.text === text && now - prev.at < DUPLICATE_WINDOW_MS;
    }

    _rememberFinalized(speaker, text, now) {
      this.lastFinalized.set(this._speakerKey(speaker), { text, at: now });
    }

    /**
     * @param {{streamId:string, speaker:?string, text:string, isFinalHint?:boolean}} evt
     * @returns {{action:string, entry:?object, finalizedEntry:?object}}
     */
    processEvent(evt) {
      const now = Date.now();
      const text = normalize(evt.text);
      if (!text) return { action: 'ignored', entry: null, finalizedEntry: null };

      const existing = this.streams.get(evt.streamId);

      if (!existing) {
        if (this._isRecentDuplicate(evt.speaker, text, now)) {
          return { action: 'duplicate-ignored', entry: null, finalizedEntry: null };
        }
        const entry = {
          id: generateId(),
          speaker: evt.speaker || null,
          text,
          isFinal: !!evt.isFinalHint,
          createdAt: now,
          updatedAt: now
        };
        this.streams.set(evt.streamId, { entry, lastText: text, lastUpdate: now });
        if (entry.isFinal) {
          this._rememberFinalized(entry.speaker, text, now);
          this.streams.delete(evt.streamId);
        }
        return { action: 'new', entry, finalizedEntry: entry.isFinal ? entry : null };
      }

      // Speaker changed on the same DOM slot: finalize old, start new.
      const speakerChanged = (existing.entry.speaker || null) !== (evt.speaker || null) && !!evt.speaker;

      if (!speakerChanged && isContinuation(existing.lastText, text)) {
        existing.entry.text = text;
        existing.entry.updatedAt = now;
        existing.lastText = text;
        existing.lastUpdate = now;
        if (evt.isFinalHint) {
          existing.entry.isFinal = true;
          this._rememberFinalized(existing.entry.speaker, text, now);
          this.streams.delete(evt.streamId);
          return { action: 'update', entry: existing.entry, finalizedEntry: existing.entry };
        }
        return { action: 'update', entry: existing.entry, finalizedEntry: null };
      }

      // Not a continuation: the previous line is done, flush it as final and
      // start a fresh entry on the same stream slot so no words are lost.
      const previous = existing.entry;
      previous.isFinal = true;
      this._rememberFinalized(previous.speaker, previous.text, now);

      if (this._isRecentDuplicate(evt.speaker, text, now)) {
        this.streams.delete(evt.streamId);
        return { action: 'finalize-and-ignore', entry: null, finalizedEntry: previous };
      }

      const next = {
        id: generateId(),
        speaker: evt.speaker || null,
        text,
        isFinal: !!evt.isFinalHint,
        createdAt: now,
        updatedAt: now
      };
      if (next.isFinal) {
        this._rememberFinalized(next.speaker, text, now);
        this.streams.delete(evt.streamId);
      } else {
        this.streams.set(evt.streamId, { entry: next, lastText: text, lastUpdate: now });
      }
      return { action: 'finalize-and-new', entry: next, finalizedEntry: previous };
    }

    /** Explicitly finalize a stream (e.g., its DOM element was removed). */
    finalizeStream(streamId) {
      const existing = this.streams.get(streamId);
      if (!existing) return null;
      existing.entry.isFinal = true;
      this._rememberFinalized(existing.entry.speaker, existing.entry.text, Date.now());
      this.streams.delete(streamId);
      return existing.entry;
    }

    /**
     * Drops a stream's pending (never-finalized) text without emitting it as
     * an entry. For adapters that detect sentence completion themselves
     * (e.g. Google Meet's rolling caption buffer) and have already emitted
     * the completed text as its own one-shot finalized entry — the old
     * pending fragment it superseded is now stale and must not surface as a
     * separate, duplicate/garbled entry.
     */
    dropStream(streamId) {
      this.streams.delete(streamId);
    }

    /** Call periodically; finalizes streams that have gone quiet. */
    flushStale(maxAgeMs = STALE_MS) {
      const now = Date.now();
      const finalized = [];
      for (const [streamId, state] of this.streams.entries()) {
        if (now - state.lastUpdate >= maxAgeMs) {
          state.entry.isFinal = true;
          this._rememberFinalized(state.entry.speaker, state.entry.text, now);
          finalized.push(state.entry);
          this.streams.delete(streamId);
        }
      }
      return finalized;
    }

    /** Finalize everything (used when capture stops). */
    flushAll() {
      const finalized = [];
      for (const [streamId, state] of this.streams.entries()) {
        state.entry.isFinal = true;
        finalized.push(state.entry);
        this.streams.delete(streamId);
      }
      return finalized;
    }
  }

  global.MTR = global.MTR || {};
  global.MTR.Deduplication = Deduplication;
  global.MTR.generateCaptionId = generateId;
  global.MTR.normalizeCaptionText = normalize;

  // Exported for Node-based unit tests (see tests/).
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { Deduplication, normalize, isContinuation, generateId };
  }
})(typeof window !== 'undefined' ? window : globalThis);
