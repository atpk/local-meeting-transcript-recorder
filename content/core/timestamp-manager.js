(function (global) {
  /**
   * Tracks meeting start time and produces absolute + relative (seconds since
   * capture start) timestamps for each caption event.
   */
  class TimestampManager {
    constructor() {
      this.startTime = null;
    }

    start(startTime) {
      this.startTime = startTime || Date.now();
      return this.startTime;
    }

    now() {
      const nowMs = Date.now();
      return {
        timestamp: new Date(nowMs).toISOString(),
        relativeTimestamp: this.startTime ? Math.round((nowMs - this.startTime) / 1000) : 0
      };
    }

    reset() {
      this.startTime = null;
    }
  }

  global.MTR = global.MTR || {};
  global.MTR.TimestampManager = TimestampManager;
})(typeof window !== 'undefined' ? window : globalThis);
