(function (global) {
  const { BaseAdapter } = global.MTR;
  const Logger = global.MTR.Logger;

  // EXPERIMENTAL: not validated against a live Zoom Web Client session in
  // this environment. Zoom's live-transcription subtitle elements are the
  // commonly documented fast path; the aria-live heuristic is the fallback.
  // Verify and update selectors before relying on this (see README).
  const SELECTORS = {
    captionsRegion: [
      '#live-transcription-subtitle',
      '.live-transcription-subtitle__content',
      '.closed-caption-wrap',
      'div[aria-live="polite"][aria-atomic="false"]'
    ],
    captionLine: ['.live-transcription-subtitle__item', '.closed-caption-line']
  };

  function findRegionHeuristically() {
    const candidates = Array.from(document.querySelectorAll('[aria-live="polite"], [aria-live="assertive"]'));
    return candidates.find((el) => el.getBoundingClientRect().width > 100) || null;
  }

  const { splitSpeakerPrefix } = global.MTR.CaptionParser;

  class ZoomAdapter extends BaseAdapter {
    constructor() {
      super();
      this.id = 'zoom';
      this.label = 'Zoom';
    }

    isInMeeting() {
      const hasToolbar = !!document.querySelector('#wc-footer, .footer__leave-btn-container, [aria-label*="Leave" i]');
      return hasToolbar || !!this.findCaptionContainer();
    }

    findCaptionContainer() {
      return BaseAdapter.queryFirst(SELECTORS.captionsRegion) || findRegionHeuristically();
    }

    getMeetingTitle() {
      return document.title.replace(/\s*[-|]\s*Zoom.*$/i, '').trim() || 'Zoom meeting';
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
      Logger.info('zoom: observing caption container');
      return () => observer.disconnect();
    }
  }

  global.MTR = global.MTR || {};
  global.MTR.ZoomAdapter = ZoomAdapter;
})(typeof window !== 'undefined' ? window : globalThis);
