(function (global) {
  const { BaseAdapter } = global.MTR;
  const Logger = global.MTR.Logger;

  const { splitSpeakerPrefix } = global.MTR.CaptionParser;

  /**
   * Fallback for any browser-based meeting app not covered by a dedicated
   * adapter. The user manually clicks the element that contains captions;
   * we then watch that subtree the same way the platform adapters do.
   * Speaker names are only extracted via the generic "Name: text" pattern
   * since there is no reliable platform-specific signal to rely on.
   */
  class GenericAdapter extends BaseAdapter {
    constructor() {
      super();
      this.id = 'generic';
      this.label = 'Generic / Unknown platform';
      this.manualContainer = null;
      this._pickerOverlay = null;
      this._pickerHandlers = null;
    }

    isInMeeting() {
      return true;
    }

    findCaptionContainer() {
      return this.manualContainer;
    }

    getMeetingTitle() {
      return document.title || 'Meeting';
    }

    /** Lets the user click the on-page element that renders captions. */
    enablePicker(onPicked) {
      if (this._pickerHandlers) this.disablePicker();

      const overlay = document.createElement('div');
      overlay.style.cssText =
        'position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #6366F1;' +
        'background:rgba(99,102,241,0.15);border-radius:4px;transition:all 60ms ease-out;display:none;';
      document.documentElement.appendChild(overlay);
      this._pickerOverlay = overlay;

      const onMove = (e) => {
        const target = e.target;
        if (!target || target === overlay) return;
        const rect = target.getBoundingClientRect();
        overlay.style.display = 'block';
        overlay.style.left = `${rect.left}px`;
        overlay.style.top = `${rect.top}px`;
        overlay.style.width = `${rect.width}px`;
        overlay.style.height = `${rect.height}px`;
      };

      const onClick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const target = e.target;
        this.manualContainer = target;
        this.disablePicker();
        Logger.info('generic: caption container manually selected', target);
        if (onPicked) onPicked(target);
      };

      const onKey = (e) => {
        if (e.key === 'Escape') this.disablePicker();
      };

      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('click', onClick, true);
      document.addEventListener('keydown', onKey, true);
      this._pickerHandlers = { onMove, onClick, onKey };
    }

    disablePicker() {
      if (this._pickerHandlers) {
        document.removeEventListener('mousemove', this._pickerHandlers.onMove, true);
        document.removeEventListener('click', this._pickerHandlers.onClick, true);
        document.removeEventListener('keydown', this._pickerHandlers.onKey, true);
        this._pickerHandlers = null;
      }
      if (this._pickerOverlay) {
        this._pickerOverlay.remove();
        this._pickerOverlay = null;
      }
    }

    observeContainer(container, emit) {
      const seenLines = new Set();

      const getLineElements = () => {
        const children = Array.from(container.children).filter((c) => BaseAdapter.cleanText(c));
        if (children.length >= 1) return children;
        return [container];
      };

      const scan = () => {
        const lineEls = getLineElements();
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
      Logger.info('generic: observing manually-selected container');
      return () => observer.disconnect();
    }
  }

  global.MTR = global.MTR || {};
  global.MTR.GenericAdapter = GenericAdapter;
})(typeof window !== 'undefined' ? window : globalThis);
