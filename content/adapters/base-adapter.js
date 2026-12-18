(function (global) {
  const Logger = global.MTR.Logger;

  /**
   * Common functionality shared by every platform adapter: stable stream-id
   * assignment per DOM node, text extraction helpers, and a resilient
   * "container watchdog" that re-finds the caption container if the platform
   * re-renders/replaces it (all meeting apps do this).
   */
  class BaseAdapter {
    constructor() {
      this.id = 'base';
      this.label = 'Base';
      this._streamIds = new WeakMap();
      this._streamCounter = 0;
      this._containerWatchdog = null;
      this._onEvent = null;
      this._observer = null;
      this._currentContainer = null;
    }

    // --- to be implemented by subclasses -----------------------------------

    /** @returns {boolean} true if the current page is an active meeting. */
    isInMeeting() {
      return false;
    }

    /** @returns {Element|null} the DOM node that contains caption lines. */
    findCaptionContainer() {
      return null;
    }

    /**
     * Given the caption container, attach whatever observation strategy is
     * needed and call this._onEvent({streamId, speaker, text, isFinalHint})
     * for every caption change. Must return a cleanup function.
     * @param {Element} container
     * @returns {Function} disconnect
     */
    observeContainer(_container) {
      throw new Error('observeContainer must be implemented by adapter');
    }

    /** @returns {string|null} best-effort meeting title. */
    getMeetingTitle() {
      return document.title || null;
    }

    // --- shared helpers ------------------------------------------------------

    getStreamId(el) {
      if (!this._streamIds.has(el)) {
        this._streamCounter += 1;
        this._streamIds.set(el, `${this.id}_stream_${this._streamCounter}`);
      }
      return this._streamIds.get(el);
    }

    /** Extracts visible text, ignoring icon/button clutter via a cheap filter. */
    static cleanText(el) {
      if (!el) return '';
      const clone = el.cloneNode(true);
      clone.querySelectorAll('button, [role="button"], svg, i.material-icons').forEach((n) => n.remove());
      return (clone.textContent || '').replace(/\s+/g, ' ').trim();
    }

    /** Try a list of selectors, return the first element found. */
    static queryFirst(selectors, root = document) {
      for (const sel of selectors) {
        const el = root.querySelector(sel);
        if (el) return el;
      }
      return null;
    }

    /**
     * Starts capture. Finds the container (polling briefly for it to appear),
     * begins observation, and keeps a watchdog running so that if the
     * container is removed/replaced (common during re-renders) we recover
     * automatically instead of silently going dark.
     */
    start(onEvent) {
      this._onEvent = onEvent;
      this._tryAttach();
      this._containerWatchdog = setInterval(() => {
        const stillThere = this._currentContainer && document.contains(this._currentContainer);
        if (!stillThere) {
          this._tryAttach();
        }
      }, 2000);
    }

    _tryAttach() {
      const container = this.findCaptionContainer();
      if (!container) return false;
      if (container === this._currentContainer) return true;

      if (this._observer) {
        try {
          this._observer();
        } catch (e) {
          Logger.warn('error disconnecting previous observer', e);
        }
        this._observer = null;
      }

      this._currentContainer = container;
      Logger.info(`${this.id}: caption container (re)attached`, container);
      this._observer = this.observeContainer(container, (evt) => {
        if (this._onEvent) this._onEvent(evt);
      });
      return true;
    }

    stop() {
      if (this._containerWatchdog) {
        clearInterval(this._containerWatchdog);
        this._containerWatchdog = null;
      }
      if (this._observer) {
        try {
          this._observer();
        } catch (e) {
          Logger.warn('error disconnecting observer on stop', e);
        }
        this._observer = null;
      }
      this._currentContainer = null;
      this._onEvent = null;
    }
  }

  global.MTR = global.MTR || {};
  global.MTR.BaseAdapter = BaseAdapter;
})(typeof window !== 'undefined' ? window : globalThis);
