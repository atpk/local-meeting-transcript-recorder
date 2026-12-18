// Shared namespace for all classic content-script files (no bundler, so files
// attach to window.MTR instead of using ES module import/export).
(function (global) {
  const PREFIX = '[MTR]';
  const ENABLED = true; // flip to false to silence debug logs in production

  function fmt(level, args) {
    return [`${PREFIX} ${level}:`, ...args];
  }

  const Logger = {
    debug(...args) {
      if (ENABLED) console.debug(...fmt('debug', args));
    },
    info(...args) {
      console.info(...fmt('info', args));
    },
    warn(...args) {
      console.warn(...fmt('warn', args));
    },
    error(...args) {
      console.error(...fmt('error', args));
    }
  };

  global.MTR = global.MTR || {};
  global.MTR.Logger = Logger;
})(typeof window !== 'undefined' ? window : globalThis);
