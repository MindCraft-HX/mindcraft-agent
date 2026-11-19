'use strict';

/**
 * CodeBuddy CLI login stream parser — extracts the authorization flow state
 * machine and authorization URL from a pty-hosted interactive `codebuddy`
 * process (In-App Login building block, P2).
 *
 * P0 protocol facts this parser is built on (CLI v2.185.0, win32):
 * - After `/login` the TUI shows "Select login method:" with four options
 *   (Chinese Site / International Site / Enterprise Domain / iOA).
 * - Enter selects the highlighted option; the CLI prints
 *   "Generating login URL..." then "Waiting for auth... (Press ESC to cancel)"
 *   repeatedly while polling.
 * - The authorization URL is printed after the literal
 *   "Browser didn't open? Use the url below to sign in:" line, shaped as
 *   https://copilot.tencent.com/login?platform=CLI&state=<uuid>&version=<v>
 * - A small ASCII QR code is rendered next to the URL; MindCraft re-renders
 *   the URL as a QR image instead of parsing the ASCII art.
 * - The TUI only renders on a real TTY: the host MUST use a pty (node-pty),
 *   plain spawn+pipe yields zero bytes.
 *
 * The parser is a pure state machine over incremental string chunks; it owns
 * no process and performs no I/O, so it is unit-testable without a pty.
 */

const LOGIN_STATES = Object.freeze({
  DETECTING: 'detecting', // waiting for the TUI to settle
  METHOD_MENU: 'method-menu', // "Select login method:" visible
  GENERATING: 'generating', // "Generating login URL..."
  WAITING_AUTH: 'waiting-auth', // polling "Waiting for auth..."
  URL_READY: 'url-ready', // authorization URL extracted
});

const AUTH_URL_RE = /https:\/\/[a-z0-9.-]+\/login\?platform=CLI[^\s"'<>\x00-\x1f]*/i;

/** Default option index for the method menu (0 = Chinese Site). */
const DEFAULT_LOGIN_METHOD_INDEX = 0;

/**
 * @param {object} [options]
 * @param {(state: string, payload?: {authorizationUrl?: string}) => void} [options.onStateChange]
 *        Called on every state transition.
 * @param {RegExp} [options.authUrlPattern] Override for tests / protocol drift.
 */
function createLoginStreamParser(options = {}) {
  const onStateChange = typeof options.onStateChange === 'function' ? options.onStateChange : null;
  const authUrlPattern = options.authUrlPattern || AUTH_URL_RE;

  let state = LOGIN_STATES.DETECTING;
  let authorizationUrl = null;
  let buffer = '';
  // Keep a bounded tail: every marker we match is short, and the pty stream
  // can re-paint the whole screen between markers.
  const BUFFER_TAIL = 8192;

  const setState = (next, payload) => {
    if (state === next) return;
    state = next;
    if (onStateChange) onStateChange(next, payload);
  };

  return {
    /**
     * Feed one pty chunk. Safe to call with any granularity; markers are
     * matched against a rolling buffer because ANSI re-paints can split them.
     * @param {string} chunk
     */
    write(chunk) {
      if (typeof chunk !== 'string' || !chunk) return;
      buffer = (buffer + chunk).slice(-BUFFER_TAIL);

      if (state === LOGIN_STATES.DETECTING && buffer.includes('Select login method:')) {
        setState(LOGIN_STATES.METHOD_MENU);
        return;
      }
      if (state === LOGIN_STATES.METHOD_MENU && /Generating login URL/i.test(buffer)) {
        setState(LOGIN_STATES.GENERATING);
        return;
      }
      if (state === LOGIN_STATES.GENERATING && /Waiting for auth/i.test(buffer)) {
        setState(LOGIN_STATES.WAITING_AUTH);
        return;
      }
      if (state === LOGIN_STATES.WAITING_AUTH) {
        // The URL line follows the "Browser didn't open?" hint, but matching
        // the hint is brittle across repaints — the URL shape is the contract.
        const m = buffer.match(authUrlPattern);
        if (m) {
          authorizationUrl = m[0];
          setState(LOGIN_STATES.URL_READY, { authorizationUrl });
        }
      }
    },

    /** Current parser state (one of LOGIN_STATES). */
    get state() {
      return state;
    },

    /** Extracted authorization URL once state is URL_READY, else null. */
    get authorizationUrl() {
      return authorizationUrl;
    },

    /**
     * Key sequence the pty host should send for a given state. The host owns
     * timing; this only maps states to keystrokes.
     */
    nextInput() {
      switch (state) {
        case LOGIN_STATES.METHOD_MENU:
          return DEFAULT_LOGIN_METHOD_INDEX === 0 ? '\r' : '\x1b[B'.repeat(DEFAULT_LOGIN_METHOD_INDEX) + '\r';
        default:
          return null;
      }
    },
  };
}

module.exports = {
  AUTH_URL_RE,
  DEFAULT_LOGIN_METHOD_INDEX,
  LOGIN_STATES,
  createLoginStreamParser,
};
