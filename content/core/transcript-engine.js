(function (global) {
  const { PlatformDetector, TimestampManager, CaptionObserver, Logger } = global.MTR;
  const NO_CAPTIONS_GRACE_MS = 8000;

  function pickAdapter(platformId) {
    const M = global.MTR;
    switch (platformId) {
      case 'google-meet':
        return new M.GoogleMeetAdapter();
      case 'microsoft-teams':
        return new M.MicrosoftTeamsAdapter();
      case 'zoom':
        return new M.ZoomAdapter();
      case 'webex':
        return new M.WebexAdapter();
      default:
        return new M.GenericAdapter();
    }
  }

  function generateSessionId(platformId) {
    return `${platformId}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  /**
   * Orchestrates platform detection, adapter lifecycle, and messaging to the
   * background service worker. Runs entirely inside the meeting tab so
   * capture survives popup closures; the background/IndexedDB side is the
   * durable store since the content script itself is destroyed on reload.
   */
  class TranscriptEngine {
    constructor() {
      this.status = 'idle'; // idle | capturing | paused | stopped
      this.sessionId = null;
      this.platform = null;
      this.adapter = null;
      this.observer = null;
      this.timestampManager = new TimestampManager();
      this.entryCount = 0;
      this.speakers = new Set();
      this._noCaptionsTimer = null;
      // Set once this page's connection to the extension is permanently
      // severed (happens whenever the extension is reloaded/updated while
      // this tab's content script is still running — Chrome has no way to
      // reconnect an already-injected script to the new extension instance).
      // Reloading this page is the only recovery; until then, stop trying so
      // we don't spam the same unrecoverable error on every caption event.
      this._contextInvalidated = false;
    }

    _send(message) {
      if (this._contextInvalidated) return;
      try {
        chrome.runtime.sendMessage({ ...message, sessionId: this.sessionId }, () => {
          if (chrome.runtime.lastError) {
            Logger.debug('sendMessage (no receiver):', chrome.runtime.lastError.message);
          }
        });
      } catch (e) {
        if (e && /Extension context invalidated/i.test(e.message || '')) {
          this._handleContextInvalidated();
        } else {
          Logger.warn('sendMessage failed', e);
        }
      }
    }

    _handleContextInvalidated() {
      if (this._contextInvalidated) return;
      this._contextInvalidated = true;
      Logger.warn(
        'Extension was reloaded/updated — this page can no longer save captions. Stopping capture; reload this page to resume.'
      );
      if (this.observer) {
        this.observer.stop();
        this.observer = null;
      }
      clearTimeout(this._noCaptionsTimer);
      this.status = 'stopped';
    }

    getState() {
      return {
        status: this.status,
        sessionId: this.sessionId,
        platform: this.platform ? this.platform.id : null,
        platformLabel: this.platform ? this.platform.label : null,
        meetingTitle: this.adapter ? this.adapter.getMeetingTitle() : null,
        meetingUrl: window.location.href,
        startTime: this.timestampManager.startTime,
        entryCount: this.entryCount,
        speakerCount: this.speakers.size
      };
    }

    startCapture(options = {}) {
      if (this.status === 'capturing') return this.getState();

      this.platform = PlatformDetector.detect(window.location.href);
      this.adapter = pickAdapter(options.forceGeneric ? 'generic' : this.platform.id);
      if (options.manualContainer) {
        this.adapter.manualContainer = options.manualContainer;
      }

      this.sessionId = generateSessionId(this.platform.id);
      this.entryCount = 0;
      this.speakers = new Set();
      const startTime = this.timestampManager.start();
      this.status = 'capturing';

      this._send({
        type: 'START_CAPTURE_ACK',
        platform: this.adapter.id,
        platformLabel: this.adapter.label,
        meetingUrl: window.location.href,
        title: this.adapter.getMeetingTitle(),
        startTime
      });

      this.observer = new CaptionObserver();
      this.observer.start(this.adapter, {
        onUpsert: (entry) => this._emitEntry(entry, false),
        onFinalized: (entry) => this._emitEntry(entry, true),
        onRawEvent: (evt) => this._sendRawEvent(evt)
      });

      this._armNoCaptionsWarning();
      Logger.info('capture started', this.getState());
      return this.getState();
    }

    _armNoCaptionsWarning() {
      clearTimeout(this._noCaptionsTimer);
      this._noCaptionsTimer = setTimeout(() => {
        if (this.status !== 'capturing') return;
        const found = this.adapter && this.adapter.findCaptionContainer();
        if (!found) {
          this._send({ type: 'CAPTIONS_NOT_AVAILABLE' });
        }
      }, NO_CAPTIONS_GRACE_MS);
    }

    /**
     * Logs the original, pre-merge adapter event as captured, independent of
     * whatever the merging algorithm decides to do with it — see README
     * "Raw caption events" for why this is kept alongside the consolidated
     * entries rather than instead of them.
     */
    _sendRawEvent(evt) {
      if (this.status === 'stopped') return;
      this._send({
        type: 'RAW_CAPTION_EVENT',
        event: {
          streamId: evt.streamId,
          speaker: evt.speaker || null,
          text: evt.text || null,
          isFinalHint: !!evt.isFinalHint,
          ended: !!evt.ended,
          discard: !!evt.discard,
          platform: this.platform.id,
          timestamp: Date.now()
        }
      });
    }

    _emitEntry(entry, isFinal) {
      if (this.status === 'stopped') return;
      this.entryCount += 1;
      if (entry.speaker) this.speakers.add(entry.speaker);

      const timestamp = new Date(entry.createdAt).toISOString();
      const relativeTimestamp = this.timestampManager.startTime
        ? Math.round((entry.createdAt - this.timestampManager.startTime) / 1000)
        : 0;

      this._send({
        type: 'CAPTION_ENTRY',
        entry: {
          id: entry.id,
          meetingId: this.sessionId,
          speaker: entry.speaker || null,
          text: entry.text,
          timestamp,
          relativeTimestamp,
          platform: this.platform.id,
          isFinal: !!isFinal
        }
      });
    }

    pauseCapture() {
      if (this.status !== 'capturing') return this.getState();
      if (this.observer) this.observer.stop();
      this.observer = null;
      this.status = 'paused';
      this._send({ type: 'CAPTURE_PAUSED' });
      Logger.info('capture paused');
      return this.getState();
    }

    resumeCapture() {
      if (this.status !== 'paused') return this.getState();
      this.status = 'capturing';
      this.observer = new CaptionObserver();
      this.observer.start(this.adapter, {
        onUpsert: (entry) => this._emitEntry(entry, false),
        onFinalized: (entry) => this._emitEntry(entry, true),
        onRawEvent: (evt) => this._sendRawEvent(evt)
      });
      this._armNoCaptionsWarning();
      this._send({ type: 'CAPTURE_RESUMED' });
      Logger.info('capture resumed');
      return this.getState();
    }

    stopCapture() {
      if (this.status === 'idle' || this.status === 'stopped') return this.getState();
      if (this.observer) this.observer.stop();
      this.observer = null;
      this.status = 'stopped';
      clearTimeout(this._noCaptionsTimer);
      this._send({ type: 'STOP_CAPTURE', endTime: Date.now() });
      Logger.info('capture stopped', this.getState());
      const state = this.getState();
      this.status = 'idle';
      this.sessionId = null;
      this.timestampManager.reset();
      return state;
    }
  }

  global.MTR = global.MTR || {};
  global.MTR.TranscriptEngine = TranscriptEngine;
  global.MTR.pickAdapter = pickAdapter;
})(typeof window !== 'undefined' ? window : globalThis);
