(function (global) {
  const { Deduplication } = global.MTR;
  const Logger = global.MTR.Logger;
  const FLUSH_INTERVAL_MS = 1000;

  /**
   * Bridges a platform adapter's raw DOM events into clean transcript
   * entries via the Deduplication/merging engine, and runs the periodic
   * stale-flush so captions whose DOM element disappears without an
   * explicit "ended" signal are still persisted instead of lost.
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
        const { finalized } = this.dedup.flushStale();
        finalized.forEach((entry) => this._callbacks.onFinalized(entry));
      }, FLUSH_INTERVAL_MS);

      Logger.info('caption-observer: started');
    }

    _emit({ upserts, finalized }) {
      upserts.forEach((entry) => this._callbacks.onUpsert(entry));
      finalized.forEach((entry) => this._callbacks.onFinalized(entry));
    }

    _handleEvent(evt) {
      if (this._callbacks.onRawEvent) this._callbacks.onRawEvent(evt);

      if (evt.discard) {
        this.dedup.dropStream(evt.streamId);
        return;
      }
      if (evt.ended) {
        this._emit(this.dedup.finalizeStream(evt.streamId));
        return;
      }
      this._emit(this.dedup.processEvent(evt));
    }

    stop() {
      if (this._flushTimer) {
        clearInterval(this._flushTimer);
        this._flushTimer = null;
      }
      if (this.adapter) {
        this.adapter.stop();
      }
      this._emit(this.dedup.flushAll());
      Logger.info('caption-observer: stopped');
    }
  }

  global.MTR = global.MTR || {};
  global.MTR.CaptionObserver = CaptionObserver;
})(typeof window !== 'undefined' ? window : globalThis);
