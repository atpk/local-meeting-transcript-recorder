(function (global) {
  const { BaseAdapter } = global.MTR;
  const Logger = global.MTR.Logger;

  // Verified 2026-12-20 against a live Teams meeting (anonymous/guest join,
  // "light meeting" experience at teams.microsoft.com/light-meetings/...).
  // Each caption is a `span[data-tid="closed-caption-text"]` holding only the
  // caption text (no name mixed in); the speaker name is a SIBLING block's
  // `span[data-tid="author"]`, not a descendant of the text span, e.g.:
  //
  //   <div class="___18l92v8 ...">                      <- common ancestor
  //     <div class="___1vxs6w3 ...">
  //       <span class="fui-ChatMessageCompact__author ..."><span data-tid="author">Jane Doe</span></span>
  //     </div>
  //     <div class="fui-Flex ...">
  //       <span data-tid="closed-caption-text">The caption text itself.</span>
  //     </div>
  //   </div>
  //
  // `captionsRegion` (the wrapper around all caption lines) was not captured
  // live, so it's an unconfirmed fast path; the proven fallback (same
  // approach verified working on Google Meet) is to watch the whole document
  // once at least one caption-text element is found anywhere.
  const SELECTORS = {
    captionsRegion: ['[data-tid="closed-captions-renderer"]', '[data-tid="closed-captions-container"]'],
    captionLine: ['[data-tid="closed-caption-text"]'],
    speaker: ['[data-tid="author"]']
  };

  function findAnyCaptionLine() {
    return BaseAdapter.queryFirst(SELECTORS.captionLine);
  }

  /** The author span is a sibling's descendant, not an ancestor of the
   * caption text — walk up a few levels looking for it rather than assuming
   * a fixed nesting depth. */
  function findSpeakerNear(el, maxLevels = 5) {
    let node = el;
    for (let i = 0; i < maxLevels && node; i++) {
      const found = node.querySelector ? node.querySelector(SELECTORS.speaker.join(',')) : null;
      if (found) return found;
      node = node.parentElement;
    }
    return null;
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
      return hasCallSurface || !!this.findCaptionContainer();
    }

    findCaptionContainer() {
      const knownRegion = BaseAdapter.queryFirst(SELECTORS.captionsRegion);
      if (knownRegion) return knownRegion;
      // No confirmed wrapper class: if a caption line exists anywhere, watch
      // the whole document rather than guess at a container (an aria-live
      // heuristic was tried on Google Meet first and turned out to grab an
      // unrelated element — same risk applies here, so it's not used).
      if (findAnyCaptionLine()) return document.body;
      return null;
    }

    getMeetingTitle() {
      return document.title.replace(/\s*\|\s*Microsoft Teams\s*$/i, '').trim() || 'Microsoft Teams meeting';
    }

    observeContainer(container, emit) {
      const seenLines = new Set();

      const scan = () => {
        const lineEls = Array.from(container.querySelectorAll(SELECTORS.captionLine.join(',')));

        const currentIds = new Set();
        for (const lineEl of lineEls) {
          const text = BaseAdapter.cleanText(lineEl);
          if (!text) continue;
          const streamId = this.getStreamId(lineEl);
          currentIds.add(streamId);
          seenLines.add(streamId);

          const speakerEl = findSpeakerNear(lineEl);
          const speaker = speakerEl ? BaseAdapter.cleanText(speakerEl) : null;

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
      Logger.info('microsoft-teams: observing caption lines', container === document.body ? '(document-wide)' : container);
      return () => {
        observer.disconnect();
        if (pending) clearTimeout(pending);
      };
    }
  }

  global.MTR = global.MTR || {};
  global.MTR.MicrosoftTeamsAdapter = MicrosoftTeamsAdapter;
})(typeof window !== 'undefined' ? window : globalThis);
