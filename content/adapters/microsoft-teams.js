(function (global) {
  const { BaseAdapter } = global.MTR;
  const Logger = global.MTR.Logger;

  // EXPERIMENTAL: Teams Web ships frequent DOM/markup changes between
  // releases. data-tid attributes are generally more stable than class
  // names, so they're tried first, but this adapter has not been validated
  // against a live Teams meeting in this environment — verify and adjust
  // before relying on it (see README "Known limitations").
  const SELECTORS = {
    captionsRegion: [
      '[data-tid="closed-captions-renderer"]',
      '[data-tid="closed-captions-container"]',
      'div[aria-live="polite"][aria-atomic="false"]'
    ],
    captionLine: ['[data-tid="closed-caption-text"]', '.fui-ChatMessageCompact', '[data-tid="caption-line"]'],
    speaker: ['[data-tid="author"]', '.fui-ChatMessageCompact__author']
  };

  function findRegionHeuristically() {
    const candidates = Array.from(document.querySelectorAll('[aria-live="polite"], [aria-live="assertive"]'));
    return candidates.find((el) => el.getBoundingClientRect().width > 100) || null;
  }

  class MicrosoftTeamsAdapter extends BaseAdapter {
    constructor() {
      super();
      this.id = 'microsoft-teams';
      this.label = 'Microsoft Teams';
    }

    isInMeeting() {
      const hasCallSurface = !!document.querySelector(
        '[data-tid="calling-join-screen"], [data-tid="call-roster"], [aria-label*="Leave" i][aria-label*="call" i]'
      );
      const hasCaptionsRegion = !!this.findCaptionContainer();
      return hasCallSurface || hasCaptionsRegion;
    }

    findCaptionContainer() {
      return BaseAdapter.queryFirst(SELECTORS.captionsRegion) || findRegionHeuristically();
    }

    getMeetingTitle() {
      return document.title.replace(/\s*\|\s*Microsoft Teams\s*$/i, '').trim() || 'Microsoft Teams meeting';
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

        const currentIds = new Set();
        for (const lineEl of lineEls) {
          const text = BaseAdapter.cleanText(lineEl);
          if (!text) continue;
          const streamId = this.getStreamId(lineEl);
          currentIds.add(streamId);
          seenLines.add(streamId);

          const speakerEl = BaseAdapter.queryFirst(SELECTORS.speaker, lineEl.closest('[role="listitem"]') || lineEl.parentElement || lineEl);
          const speaker = speakerEl ? BaseAdapter.cleanText(speakerEl) : null;
          const captionText = speaker && text.startsWith(speaker) ? text.slice(speaker.length).trim() : text;

          emit({ streamId, speaker, text: captionText, isFinalHint: false });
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
      Logger.info('microsoft-teams: observing caption container');
      return () => observer.disconnect();
    }
  }

  global.MTR = global.MTR || {};
  global.MTR.MicrosoftTeamsAdapter = MicrosoftTeamsAdapter;
})(typeof window !== 'undefined' ? window : globalThis);
