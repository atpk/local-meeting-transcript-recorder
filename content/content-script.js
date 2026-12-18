(function () {
  // Guards against double-injection: the manifest auto-injects this bundle
  // on the four known platforms at document_idle, but the popup can also
  // inject it on demand (for the generic fallback, or if it's opened before
  // document_idle fires). Without this, a second run would register a
  // second TranscriptEngine and a second onMessage listener.
  if (window.__MTR_CONTENT_LOADED__) return;
  window.__MTR_CONTENT_LOADED__ = true;

  const { PlatformDetector, TranscriptEngine, pickAdapter, Logger } = window.MTR;

  const engine = new TranscriptEngine();
  let detectionAdapter = null;
  let genericPickerAdapter = null;

  function getDetectionAdapter() {
    const platform = PlatformDetector.detect(window.location.href);
    if (!detectionAdapter || detectionAdapter.id !== platform.id) {
      detectionAdapter = pickAdapter(platform.id);
    }
    return { platform, adapter: detectionAdapter };
  }

  function getTabInfo() {
    const { platform, adapter } = getDetectionAdapter();
    let captionsDetected = false;
    let isInMeeting = false;
    try {
      isInMeeting = adapter.isInMeeting();
      captionsDetected = !!adapter.findCaptionContainer();
    } catch (e) {
      Logger.warn('detection error', e);
    }
    return {
      platform: platform.id,
      platformLabel: platform.label,
      isInMeeting,
      captionsDetected,
      engineState: engine.getState(),
      url: window.location.href
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return undefined;

    switch (message.type) {
      case 'PING':
        sendResponse({ alive: true });
        return undefined;

      case 'GET_TAB_INFO':
        sendResponse(getTabInfo());
        return undefined;

      case 'START_CAPTURE':
        sendResponse(engine.startCapture());
        return undefined;

      case 'START_GENERIC_PICKER':
        if (!genericPickerAdapter) genericPickerAdapter = window.MTR.pickAdapter('generic');
        genericPickerAdapter.enablePicker((pickedEl) => {
          const state = engine.startCapture({ forceGeneric: true, manualContainer: pickedEl });
          chrome.runtime.sendMessage({ type: 'GENERIC_CAPTURE_STARTED', state }, () => {
            if (chrome.runtime.lastError) Logger.debug(chrome.runtime.lastError.message);
          });
        });
        sendResponse({ pickerActive: true });
        return undefined;

      case 'PAUSE_CAPTURE':
        sendResponse(engine.pauseCapture());
        return undefined;

      case 'RESUME_CAPTURE':
        sendResponse(engine.resumeCapture());
        return undefined;

      case 'STOP_CAPTURE':
        sendResponse(engine.stopCapture());
        return undefined;

      case 'GET_ENGINE_STATE':
        sendResponse(engine.getState());
        return undefined;

      default:
        return undefined;
    }
  });

  window.addEventListener('beforeunload', () => {
    if (engine.status === 'capturing' || engine.status === 'paused') {
      engine.stopCapture();
    }
  });

  Logger.info('content script loaded on', window.location.href);
})();
