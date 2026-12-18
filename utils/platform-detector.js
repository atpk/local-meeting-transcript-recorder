(function (global) {
  const PLATFORMS = {
    'google-meet': {
      id: 'google-meet',
      label: 'Google Meet',
      test: (url) => /^https:\/\/meet\.google\.com\//.test(url)
    },
    'microsoft-teams': {
      id: 'microsoft-teams',
      label: 'Microsoft Teams',
      test: (url) => /^https:\/\/teams\.(microsoft|live)\.com\//.test(url)
    },
    zoom: {
      id: 'zoom',
      label: 'Zoom',
      test: (url) => /^https:\/\/[^/]*\.zoom\.us\//.test(url)
    },
    webex: {
      id: 'webex',
      label: 'Cisco Webex',
      test: (url) => /^https:\/\/[^/]*\.webex\.com\//.test(url)
    }
  };

  function detect(url) {
    for (const key of Object.keys(PLATFORMS)) {
      if (PLATFORMS[key].test(url)) return PLATFORMS[key];
    }
    return { id: 'generic', label: 'Unknown platform', test: () => true };
  }

  global.MTR = global.MTR || {};
  global.MTR.PlatformDetector = { detect, PLATFORMS };
})(typeof window !== 'undefined' ? window : globalThis);
