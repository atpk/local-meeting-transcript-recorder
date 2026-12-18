(function (global) {
  const { BaseAdapter } = global.MTR;
  const Logger = global.MTR.Logger;

  // EXPERIMENTAL: not validated against a live Webex Web Meetings session in
  // this environment. Uses the generic aria-live heuristic plus a couple of
  // commonly reported class names as a fast path. Verify and update
  // selectors before relying on this (see README).
  const SELECTORS = {
    captionsRegion: ['.caption-view-wrapper', '.closed-caption-container', 'div[aria-live="polite"][aria-atomic="false"]'],
    captionLine: ['.caption-line', '.closed-caption-text-line']
  };

  function findRegionHeuristically() {
    const candidates = Array.from(document.querySelectorAll('[aria-live="polite"], [aria-live="assertive"]'));
    return candidates.find((el) => el.getBoundingClientRect().width > 100) || null;
  }

  const { splitSpeakerPrefix } = global.MTR.CaptionParser;

  class WebexAdapter extends BaseAdapter {
    constructor() {
      super();
      this.id = 'webex';
      this.label = 'Cisco Webex';
    }

    isInMeeting() {
      const hasToolbar = !!document.querySelector('[aria-label*="Leave meeting" i], [class*="meeting-controls" i]');
      return hasToolbar || !!this.findCaptionContainer();
    }

    findCaptionContainer() {
      return BaseAdapter.queryFirst(SELECTORS.captionsRegion) || findRegionHeuristically();
    }

    getMeetingTitle() {
      return document.title.replace(/\s*[-|]\s*Webex.*$/i, '').trim() || 'Webex meeting';
    }

    observeContainer(container, emit) {
      const seenLines = new Set();

      const scan = () => {
        let lineEls = [];
        for (const sel of SELECTORS.captionLine) {
          lineEls = Array.from(container.querySelectorAll(sel));
          if (lineEls.length) break;
        }
        if (!lineEls.length) {
          lineEls = Array.from(container.children).filter((c) => BaseAdapter.cleanText(c));
        }
        if (!lineEls.length && BaseAdapter.cleanText(container)) {
          lineEls = [container];
        }

        const currentIds = new Set();
        for (const lineEl of lineEls) {
          const rawText = BaseAdapter.cleanText(lineEl);
          if (!rawText) continue;
          const streamId = this.getStreamId(lineEl);
          currentIds.add(streamId);
          seenLines.add(streamId);

          const { speaker, text } = splitSpeakerPrefix(rawText);
          emit({ streamId, speaker, text, isFinalHint: false });
        }

        for (const streamId of Array.from(seenLines)) {
          if (!currentIds.has(streamId)) {
            emit({ streamId, ended: true });
            seenLines.delete(streamId);
          }
        }
      };

      scan();
      const observer = new MutationObserver(() => scan());
      observer.observe(container, { childList: true, subtree: true, characterData: true });
      Logger.info('webex: observing caption container');
      return () => observer.disconnect();
    }
  }

  global.MTR = global.MTR || {};
  global.MTR.WebexAdapter = WebexAdapter;
})(typeof window !== 'undefined' ? window : globalThis);
