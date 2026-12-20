(function (global) {
  const { BaseAdapter } = global.MTR;
  const Logger = global.MTR.Logger;

  // Verified 2026-12-18 against a live Google Meet call. Each caption line
  // is a `div.nMcdL.bj4p3b` containing an avatar+name block (`.adE6rb` ->
  // `.KcIKyf` -> `.NWpY1d` holds the plain speaker name) and a sibling
  // `.ygicle.VbkSUe` div holding the caption text, e.g.:
  //
  //   <div class="nMcdL bj4p3b Ko0wxc">
  //     <div class="adE6rb"><img ...><div class="KcIKyf jxFHg">
  //       <span class="NWpY1d">Pranav</span>
  //     </div></div>
  //     <div class="ygicle VbkSUe">Hello, how are you doing? ...</div>
  //   </div>
  //
  // Google's class names are obfuscated and can change between releases, so
  // these are still isolated here for easy updating; `.captionsRegion` is an
  // *unconfirmed* fast path (no live Meet session exposed a real wrapper
  // class during verification — the obvious `aria-live` approach turned out
  // to be a dead end: Meet's only aria-live nodes are 0x1px screen-reader
  // announcers unrelated to captions, not the visible caption panel). If the
  // fast path below doesn't match, we fall back to searching the whole
  // document for a caption-line element instead of guessing at a region.
  const SELECTORS = {
    captionsRegion: ['div.a4cQT', '[jsname="dsyhDe"]'],
    captionLine: ['.nMcdL.bj4p3b', '.nMcdL'],
    speakerName: ['.NWpY1d', '.KcIKyf'],
    captionText: ['.ygicle.VbkSUe', '.VbkSUe', '.ygicle']
  };

  const { looksLikeName } = global.MTR.CaptionParser;

  function findAnyCaptionLine() {
    return BaseAdapter.queryFirst(SELECTORS.captionLine);
  }

  function extractSpeakerAndText(lineEl) {
    const nameEl = BaseAdapter.queryFirst(SELECTORS.speakerName, lineEl);
    const textEl = BaseAdapter.queryFirst(SELECTORS.captionText, lineEl);
    if (textEl) {
      const speakerCandidate = nameEl ? BaseAdapter.cleanText(nameEl) : '';
      return {
        speaker: speakerCandidate && looksLikeName(speakerCandidate) ? speakerCandidate : null,
        text: BaseAdapter.cleanText(textEl)
      };
    }

    // Structural fallback if Google changes the exact classes again: assume
    // the line's first child is a short name-like label and the rest is text.
    const children = Array.from(lineEl.children).filter((c) => BaseAdapter.cleanText(c));
    if (children.length >= 2) {
      const speakerCandidate = BaseAdapter.cleanText(children[0]);
      const textCandidate = children
        .slice(1)
        .map((c) => BaseAdapter.cleanText(c))
        .join(' ')
        .trim();
      if (textCandidate && looksLikeName(speakerCandidate)) {
        return { speaker: speakerCandidate, text: textCandidate };
      }
    }
    return { speaker: null, text: BaseAdapter.cleanText(lineEl) };
  }

  class GoogleMeetAdapter extends BaseAdapter {
    constructor() {
      super();
      this.id = 'google-meet';
      this.label = 'Google Meet';
    }

    isInMeeting() {
      const inCallPath = /^\/[a-z]{3,4}-[a-z]{4}-[a-z]{3,4}($|\?)/.test(window.location.pathname);
      const hasCallToolbar = !!document.querySelector('[aria-label*="leave" i], [aria-label*="Leave call" i]');
      return inCallPath || hasCallToolbar;
    }

    findCaptionContainer() {
      const knownRegion = BaseAdapter.queryFirst(SELECTORS.captionsRegion);
      if (knownRegion) return knownRegion;
      // No confirmed wrapper class to scope to: if at least one caption line
      // exists anywhere on the page, watch the whole document for lines
      // appearing/updating/disappearing rather than guessing at a container
      // (which is what previously caused an unrelated aria-live node to be
      // captured instead of real captions).
      if (findAnyCaptionLine()) return document.body;
      return null;
    }

    getMeetingTitle() {
      const el = document.querySelector('[data-meeting-title]');
      if (el) return BaseAdapter.cleanText(el);
      return document.title.replace(/\s*-\s*Google Meet\s*$/i, '').trim() || 'Google Meet';
    }

    // Meet keeps a rolling multi-sentence buffer in a single line element
    // (confirmed live: one `.ygicle.VbkSUe` div held six already-complete
    // sentences at once, and can drop old ones from the front once the
    // window is full). Sentence-splitting, sliding-window reconstruction,
    // and duplicate suppression are all handled generically by the merging
    // engine (content/core/deduplication.js) now — this adapter just reports
    // whatever the line currently shows on every scan, same as every other
    // adapter.
    observeContainer(container, emit) {
      const seenLines = new Set();

      const scan = () => {
        let lineEls = [];
        for (const sel of SELECTORS.captionLine) {
          lineEls = Array.from(container.querySelectorAll(sel));
          if (lineEls.length) break;
        }

        const currentIds = new Set();
        for (const lineEl of lineEls) {
          const { speaker, text } = extractSpeakerAndText(lineEl);
          if (!text) continue;
          const streamId = this.getStreamId(lineEl);
          currentIds.add(streamId);
          seenLines.add(streamId);
          emit({ streamId, speaker, text, isFinalHint: false });
        }

        // Lines that disappeared from the DOM are done; tell the engine so
        // any still-open fragment for them is finalized rather than lost.
        for (const streamId of Array.from(seenLines)) {
          if (!currentIds.has(streamId)) {
            emit({ streamId, ended: true });
            seenLines.delete(streamId);
          }
        }
      };

      scan();

      // Debounced: when `container` is document.body (the common case, see
      // findCaptionContainer above) mutations elsewhere in the call UI
      // (timers, video tiles, reactions) would otherwise trigger a rescan
      // far more often than captions actually change.
      let pending = null;
      const scheduleScan = () => {
        if (pending) return;
        pending = setTimeout(() => {
          pending = null;
          scan();
        }, 150);
      };

      const observer = new MutationObserver(scheduleScan);
      observer.observe(container, { childList: true, subtree: true, characterData: true });
      Logger.info('google-meet: observing caption lines', container === document.body ? '(document-wide)' : container);
      return () => {
        observer.disconnect();
        if (pending) clearTimeout(pending);
      };
    }
  }

  global.MTR = global.MTR || {};
  global.MTR.GoogleMeetAdapter = GoogleMeetAdapter;
})(typeof window !== 'undefined' ? window : globalThis);
