(function (global) {
  // --- tunables -------------------------------------------------------------
  // A stream quiet longer than this is finalized even with no explicit signal
  // (disappearing DOM elements, abrupt speaker drop-off). Must stay larger
  // than APPEND_GAP_MS so a legitimate mid-sentence pause (scenario B: "The
  // deployment is" ... pause ... "scheduled for") gets a chance to be
  // reattached before the periodic stale sweep finalizes it prematurely.
  const STALE_MS = 5000;
  // How long a gap between two same-speaker fragments is still short enough
  // to treat the second as a continuation of the first (incremental addition)
  // rather than a new, unrelated utterance. Halved when speaker identity is
  // unknown on either side, per the "be conservative without speaker info"
  // rule. This is a cap on merging, not proof of completion by itself — a
  // fragment ending in terminal punctuation is still split out and finalized
  // immediately regardless of how much time has passed.
  const APPEND_GAP_MS = 4000;
  const APPEND_GAP_MS_NO_SPEAKER = 1500;
  // Absorbs the same mutation firing twice (or two DOM slots reporting the
  // same finalized line) — not a tool for deduplicating genuine repeated
  // speech, which is why the window is short.
  const DUPLICATE_WINDOW_MS = 800;
  // Minimum number of overlapping words required to treat a sliding-window
  // caption buffer (suffix of old text == prefix of new text) as a real
  // continuation rather than a coincidental shared word like "the".
  const MIN_OVERLAP_WORDS = 2;

  function normalize(text) {
    return (text || '').replace(/\s+/g, ' ').trim();
  }

  function tokenize(text) {
    return normalize(text)
      .toLowerCase()
      .replace(/[.,!?;:"'’“”]/g, '')
      .split(' ')
      .filter(Boolean);
  }

  /**
   * Splits already-terminated sentences (ending in . ! or ?) off the front of
   * `text`, returning them in order plus whatever incomplete fragment is left
   * trailing. Never drops characters: `complete.join(' ') + trailing`
   * (modulo whitespace) reconstructs the input.
   */
  function splitComplete(text) {
    const complete = [];
    const re = /[^.!?]*[.!?]+/g;
    let lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      const sentence = m[0].trim();
      if (sentence) complete.push(sentence);
      lastIndex = re.lastIndex;
    }
    return { complete, trailing: text.slice(lastIndex).trim() };
  }

  /**
   * Looks for a sliding-window relationship: some tail of `prev` (at least
   * MIN_OVERLAP_WORDS words) equals the head of `next`. This is what a
   * caption buffer that drops old content while appending new content looks
   * like structurally (confirmed live on Google Meet). Returns the words of
   * `next` beyond the overlap, or null if no such relationship exists.
   */
  function overlapTailWords(prev, next) {
    const prevWords = prev.split(' ').filter(Boolean);
    const nextWords = next.split(' ').filter(Boolean);
    const maxOverlap = Math.min(prevWords.length, nextWords.length, 10);
    for (let k = maxOverlap; k >= MIN_OVERLAP_WORDS; k--) {
      const prevTail = prevWords.slice(-k).join(' ');
      const nextHead = nextWords.slice(0, k).join(' ');
      if (prevTail === nextHead) {
        return nextWords.slice(k);
      }
    }
    return null;
  }

  function longestCommonPrefixLen(a, b) {
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return i;
  }

  /**
   * Deterministic, non-fuzzy correction check: two phrases of similar length
   * that share most of their leading tokens verbatim, but are NOT already a
   * prefix/suffix of one another (that's growth, handled earlier). Matches
   * "We will deploy it on Thursday." -> "...on Friday." — same shape, a
   * provisional detail revised — without relying on edit-distance/fuzzy
   * scoring alone (token overlap is a confirming signal, not the decider).
   */
  function isLikelyCorrection(prevText, nextText) {
    if (!prevText || !nextText) return false;
    if (nextText.startsWith(prevText) || prevText.startsWith(nextText)) return false;
    const a = tokenize(prevText);
    const b = tokenize(nextText);
    if (!a.length || !b.length) return false;
    if (Math.abs(a.length - b.length) > 2) return false;
    const commonPrefix = longestCommonPrefixLen(a, b);
    if (commonPrefix < 1) return false;
    const minLen = Math.min(a.length, b.length);
    const prefixRatio = commonPrefix / minLen;
    const overlapSet = new Set(a.filter((t) => b.includes(t)));
    const jaccard = overlapSet.size / new Set([...a, ...b]).size;
    return prefixRatio >= 0.5 && jaccard >= 0.4;
  }

  function endsWithTerminalPunctuation(text) {
    return /[.!?]\s*$/.test(text);
  }

  let idCounter = 0;
  function generateId() {
    idCounter += 1;
    return `cap_${Date.now()}_${idCounter}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function freshStreamState(now) {
    return {
      speaker: null,
      openText: '',
      openEntryId: null,
      segmentStartedAt: null,
      lastRawText: '',
      // The most recently *finalized* (committed) sentence from this stream,
      // kept so a follow-up correction ("...Thursday." -> "...Friday.") can
      // be detected and applied in place even after the original was already
      // committed, by reusing its id rather than emitting a duplicate entry.
      lastCommittedText: null,
      lastCommittedId: null,
      lastCommittedCreatedAt: null,
      lastUpdate: now
    };
  }

  /**
   * Consolidates raw, progressively-updating caption events into clean
   * transcript entries. One raw DOM-sourced stream of events (same on-screen
   * line/element) can yield zero, one, or several finalized entries per call
   * — e.g. a caption buffer that reveals two complete sentences in one
   * mutation — so processEvent returns arrays rather than a single result.
   *
   * Core relationship checks, in priority order, whenever a stream receives
   * new raw text (see _mergeRaw): identical re-fire (no-op) -> prefix growth
   * -> sliding-window overlap join -> likely correction (replace) ->
   * same-speaker incremental addition within a short gap (append) ->
   * otherwise treated as a new, unrelated utterance (old one finalized and
   * preserved, never merged away — rule: "if uncertain, keep separate").
   * Every event also reconstructed from English sentence terminators as its
   * own entry the instant it appears, which is what makes a Google Meet-style
   * rolling multi-sentence buffer collapse into one entry per sentence
   * without caring about the window sliding later.
   */
  class Deduplication {
    constructor(options = {}) {
      this.streams = new Map(); // streamId -> stream state
      this.lastFinalized = new Map(); // speakerKey -> { text, at }
      this.staleMs = options.staleMs || STALE_MS;
      this.appendGapMs = options.appendGapMs || APPEND_GAP_MS;
      this.appendGapMsNoSpeaker = options.appendGapMsNoSpeaker || APPEND_GAP_MS_NO_SPEAKER;
    }

    _speakerKey(speaker) {
      return speaker ? `s:${speaker}` : 's:__unknown__';
    }

    _isRecentDuplicate(speaker, text, now) {
      const prev = this.lastFinalized.get(this._speakerKey(speaker));
      if (!prev) return false;
      return prev.text === text && now - prev.at < DUPLICATE_WINDOW_MS;
    }

    _rememberFinalized(speaker, text, now) {
      this.lastFinalized.set(this._speakerKey(speaker), { text, at: now });
    }

    _makeEntry(state, text, now, isFinal) {
      return {
        id: state.openEntryId || generateId(),
        speaker: state.speaker,
        text,
        isFinal,
        createdAt: state.segmentStartedAt != null ? state.segmentStartedAt : now,
        updatedAt: now
      };
    }

    /** Finalizes whatever is currently open for a stream, if anything. */
    _finalizeOpen(state, now, finalized) {
      if (!state.openText) return;
      if (this._isRecentDuplicate(state.speaker, state.openText, now)) {
        state.openText = '';
        state.openEntryId = null;
        state.segmentStartedAt = null;
        return;
      }
      const entry = this._makeEntry(state, state.openText, now, true);
      this._rememberFinalized(state.speaker, state.openText, now);
      finalized.push(entry);
      state.lastCommittedText = entry.text;
      state.lastCommittedId = entry.id;
      state.lastCommittedCreatedAt = entry.createdAt;
      state.openText = '';
      state.openEntryId = null;
      state.segmentStartedAt = null;
    }

    /**
     * Commits any newly-completed sentences found in `candidateText`.
     * `candidateText` is always built from `state.openText` (which only ever
     * holds not-yet-committed content), so it structurally never re-includes
     * already-committed material — no "have we seen this text before" guard
     * is needed, which matters because such a guard would wrongly swallow a
     * genuine repeated sentence/phrase appearing twice in the same buffer.
     * `reuseId`, when given, is used for the FIRST sentence found (the
     * correction-of-last-committed case) so storage overwrites in place.
     */
    _commitCompleteSentences(state, candidateText, now, finalized, reuseId) {
      const { complete, trailing } = splitComplete(candidateText);
      let committedAny = false;
      complete.forEach((sentence, i) => {
        if (this._isRecentDuplicate(state.speaker, sentence, now)) return;
        const isReused = !!reuseId && i === 0;
        const id = isReused ? reuseId : generateId();
        const createdAt = isReused ? state.lastCommittedCreatedAt : state.segmentStartedAt != null ? state.segmentStartedAt : now;
        const entry = { id, speaker: state.speaker, text: sentence, isFinal: true, createdAt, updatedAt: now };
        this._rememberFinalized(state.speaker, sentence, now);
        finalized.push(entry);
        state.lastCommittedText = sentence;
        state.lastCommittedId = id;
        state.lastCommittedCreatedAt = createdAt;
        committedAny = true;
      });
      return { trailing, committedAny };
    }

    /**
     * Classifies the relationship between the stream's last raw text and the
     * newly-observed raw text, applies the corresponding update to the
     * stream's open (uncommitted) text, splits out any newly-complete
     * sentences, and returns what changed. This is the one function both a
     * brand-new stream and an ongoing one funnel through (a brand-new stream
     * just starts with lastRawText/openText both empty, which naturally
     * degrades every relationship check to "no prior text" and falls through
     * to adopting the text as-is).
     */
    _mergeRaw(state, text, now, upserts, finalized) {
      const prevRaw = state.lastRawText;
      let newOpenText = null;
      let reuseId = null;
      let isNewSegment = !state.openEntryId;

      if (text === prevRaw) {
        // Identical re-fire of the same mutation — nothing changed.
        state.lastUpdate = now;
        return;
      }

      if (prevRaw && text.startsWith(prevRaw)) {
        // Prefix growth: the platform resent the whole accumulating line.
        newOpenText = `${state.openText}${text.slice(prevRaw.length)}`;
      } else if (prevRaw) {
        const tailWords = overlapTailWords(prevRaw, text);
        if (tailWords) {
          // Sliding window: old leading content was dropped, new trailing
          // words were added. Our own openText already has the dropped
          // content accounted for (or already committed), so only the
          // genuinely new tail words need to be appended.
          newOpenText = tailWords.length ? normalize(`${state.openText} ${tailWords.join(' ')}`) : state.openText;
        } else if (state.openText && isLikelyCorrection(state.openText, text)) {
          // Provisional detail revised (e.g. "...Thursday." -> "...Friday.")
          // while still open.
          newOpenText = text;
        } else if (!state.openText && state.lastCommittedText && isLikelyCorrection(state.lastCommittedText, text)) {
          // Same revision, but the original was already committed/finalized
          // (e.g. it ended in punctuation before the correction arrived).
          // Reuse its id so this replaces it in storage instead of adding a
          // duplicate entry.
          newOpenText = text;
          reuseId = state.lastCommittedId;
        }
      }

      if (newOpenText === null) {
        // No structural relationship found: either this is genuinely new
        // content, or it's a continuation arriving as a disjoint fragment
        // (adapters that emit incremental chunks rather than a resent
        // growing buffer). Speaker identity was already reconciled by the
        // caller (a real speaker change finalizes and resets before this
        // point runs), so reaching here means same-speaker-or-unknown; an
        // unknown speaker just gets a shorter, more conservative gap.
        const gap = state.lastUpdate ? now - state.lastUpdate : 0;
        const maxGap = state.speaker ? this.appendGapMs : this.appendGapMsNoSpeaker;
        const canAppend = state.openText && !endsWithTerminalPunctuation(state.openText) && gap <= maxGap;

        if (canAppend) {
          newOpenText = normalize(`${state.openText} ${text}`);
        } else {
          // Unrelated to whatever was open: preserve the old segment as its
          // own entry rather than risk losing or garbling it, then start a
          // fresh segment with the new text.
          this._finalizeOpen(state, now, finalized);
          newOpenText = text;
          isNewSegment = true;
        }
      }

      const { trailing, committedAny } = this._commitCompleteSentences(state, newOpenText, now, finalized, reuseId);
      if (committedAny) isNewSegment = true;

      state.openText = trailing;
      if (trailing) {
        if (isNewSegment || !state.openEntryId) {
          state.openEntryId = generateId();
          state.segmentStartedAt = now;
        }
        upserts.push(this._makeEntry(state, trailing, now, false));
      } else {
        state.openEntryId = null;
        state.segmentStartedAt = null;
      }

      state.lastRawText = text;
      state.lastUpdate = now;
    }

    /**
     * @param {{streamId:string, speaker:?string, text:string, isFinalHint?:boolean, timestamp?:number}} evt
     * @returns {{upserts:object[], finalized:object[]}}
     */
    processEvent(evt) {
      const now = evt.timestamp != null ? evt.timestamp : Date.now();
      const text = normalize(evt.text);
      const upserts = [];
      const finalized = [];
      if (!text) return { upserts, finalized };

      let state = this.streams.get(evt.streamId);
      const speaker = evt.speaker || null;

      if (!state) {
        state = freshStreamState(now);
        this.streams.set(evt.streamId, state);
      }

      const speakerChanged = speaker && state.speaker && speaker !== state.speaker;
      if (speakerChanged) {
        this._finalizeOpen(state, now, finalized);
        state.lastRawText = '';
        // A correction should never jump across a speaker change.
        state.lastCommittedText = null;
        state.lastCommittedId = null;
        state.lastCommittedCreatedAt = null;
      }
      if (speaker) state.speaker = speaker;

      this._mergeRaw(state, text, now, upserts, finalized);

      if (evt.isFinalHint && state.openText) {
        this._finalizeOpen(state, now, finalized);
      }

      return { upserts, finalized };
    }

    /** Drops a stream's pending text without emitting it (rarely needed now
     * that sentence-splitting is generic, but kept for adapters that detect
     * their own stream boundaries and want to discard without a trace). */
    dropStream(streamId) {
      this.streams.delete(streamId);
    }

    /** Explicitly finalizes a stream (e.g. its DOM element was removed). */
    finalizeStream(streamId, timestamp) {
      const now = timestamp != null ? timestamp : Date.now();
      const state = this.streams.get(streamId);
      const finalized = [];
      if (!state) return { upserts: [], finalized };
      this._finalizeOpen(state, now, finalized);
      this.streams.delete(streamId);
      return { upserts: [], finalized };
    }

    /** Call periodically; finalizes streams that have gone quiet. */
    flushStale(maxAgeMs, timestamp) {
      const now = timestamp != null ? timestamp : Date.now();
      const threshold = maxAgeMs != null ? maxAgeMs : this.staleMs;
      const finalized = [];
      for (const [streamId, state] of this.streams.entries()) {
        if (now - state.lastUpdate >= threshold) {
          this._finalizeOpen(state, now, finalized);
          this.streams.delete(streamId);
        }
      }
      return { upserts: [], finalized };
    }

    /** Finalizes everything (used when capture stops). */
    flushAll(timestamp) {
      const now = timestamp != null ? timestamp : Date.now();
      const finalized = [];
      for (const [streamId, state] of this.streams.entries()) {
        this._finalizeOpen(state, now, finalized);
        this.streams.delete(streamId);
      }
      return { upserts: [], finalized };
    }
  }

  global.MTR = global.MTR || {};
  global.MTR.Deduplication = Deduplication;
  global.MTR.generateCaptionId = generateId;
  global.MTR.normalizeCaptionText = normalize;
  global.MTR.splitCompleteSentences = splitComplete;

  // Exported for Node-based unit tests (see tests/).
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      Deduplication,
      normalize,
      tokenize,
      splitComplete,
      overlapTailWords,
      isLikelyCorrection,
      generateId
    };
  }
})(typeof window !== 'undefined' ? window : globalThis);
