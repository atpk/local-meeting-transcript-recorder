(function (global) {
  const { Deduplication } = global.MTR;
  const Logger = global.MTR.Logger;
  const FLUSH_INTERVAL_MS = 1000;

  /**
   * Bridges a platform adapter's raw DOM events into clean transcript
   * entries via the Deduplication engine, and runs the periodic stale-flush
   * so captions whose DOM element disappears without an explicit "ended"
   * signal are still persisted instead of lost.
   */
  class CaptionObserver {
    constructor() {
      this.dedup = new Deduplication();
      this.adapter = null;
      this._flushTimer = null;
      this._callbacks = null;
    }

    /**
     * @param {object} adapter - started/stopped by this observer
     * @param {{onUpsert:Function, onFinalized:Function}} callbacks
     */
    start(adapter, callbacks) {
      this.adapter = adapter;
      this._callbacks = callbacks;

      adapter.start((evt) => this._handleEvent(evt));

      this._flushTimer = setInterval(() => {
        const finalized = this.dedup.flushStale();
        finalized.forEach((entry) => this._callbacks.onFinalized(entry));
      }, FLUSH_INTERVAL_MS);

      Logger.info('caption-observer: started');
    }

    _handleEvent(evt) {
      if (evt.discard) {
        this.dedup.dropStream(evt.streamId);
        return;
      }
      if (evt.ended) {
        const finalized = this.dedup.finalizeStream(evt.streamId);
        if (finalized) this._callbacks.onFinalized(finalized);
        return;
      }

      const result = this.dedup.processEvent(evt);
      switch (result.action) {
        case 'new':
        case 'update':
          this._callbacks.onUpsert(result.entry);
          if (result.finalizedEntry) this._callbacks.onFinalized(result.finalizedEntry);
          break;
        case 'finalize-and-new':
          this._callbacks.onFinalized(result.finalizedEntry);
          this._callbacks.onUpsert(result.entry);
          break;
        case 'finalize-and-ignore':
          this._callbacks.onFinalized(result.finalizedEntry);
          break;
        case 'duplicate-ignored':
        case 'ignored':
        default:
          break;
      }
    }

    stop() {
      if (this._flushTimer) {
        clearInterval(this._flushTimer);
        this._flushTimer = null;
      }
      if (this.adapter) {
        this.adapter.stop();
      }
      const remaining = this.dedup.flushAll();
      remaining.forEach((entry) => this._callbacks && this._callbacks.onFinalized(entry));
      Logger.info('caption-observer: stopped');
    }
  }

  global.MTR = global.MTR || {};
  global.MTR.CaptionObserver = CaptionObserver;
})(typeof window !== 'undefined' ? window : globalThis);
