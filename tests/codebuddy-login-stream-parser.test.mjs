'use strict';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require2 = createRequire(import.meta.url);
const {
  AUTH_URL_RE,
  DEFAULT_LOGIN_METHOD_INDEX,
  LOGIN_STATES,
  createLoginStreamParser,
} = require2('../packages/agent/electron/codebuddy/loginStreamParser.js');

// P0 真实捕获片段（CLI v2.185.0, node-pty, win32; fixtures/codebuddy/README.md）
const REAL_URL = 'https://copilot.tencent.com/login?platform=CLI&state=fb33feb4-a451-4b40-a3fa-07fadc06c645&version=2.185.0';

test('login parser walks the full state machine over realistic pty output', () => {
  const seen = [];
  const parser = createLoginStreamParser({ onStateChange: (s) => seen.push(s) });

  assert.equal(parser.state, LOGIN_STATES.DETECTING);
  parser.write('\x1b[2J\r\n Select login method:\r\n\r\n Log in via Chinese Site\r\n');
  assert.equal(parser.state, LOGIN_STATES.METHOD_MENU);
  assert.equal(parser.nextInput(), '\r'); // default = Chinese Site

  parser.write('Generating login URL...\r\n');
  assert.equal(parser.state, LOGIN_STATES.GENERATING);
  assert.equal(parser.nextInput(), null);

  parser.write(' Waiting for auth... (Press ESC to cancel)\r\n');
  assert.equal(parser.state, LOGIN_STATES.WAITING_AUTH);

  parser.write('Browser didn\'t open? Use the url below to sign in:\r\n' + REAL_URL + '\r\n');
  assert.equal(parser.state, LOGIN_STATES.URL_READY);
  assert.equal(parser.authorizationUrl, REAL_URL);
  // transitions were each reported exactly once
  assert.deepEqual(seen, [
    LOGIN_STATES.METHOD_MENU,
    LOGIN_STATES.GENERATING,
    LOGIN_STATES.WAITING_AUTH,
    LOGIN_STATES.URL_READY,
  ]);
});

test('login parser matches markers split across arbitrary chunk boundaries', () => {
  const parser = createLoginStreamParser();
  const stream = [
    '\x1b[?25l\r\n\r\n Select login met',
    'hod:\r\n\r\n Log in via Chinese Site\r\n',
    'Generating login UR',
    'L...\r\n',
    ' Waiting for auth... (Press ESC to cancel)\r\n Waiting for auth...',
    'Browser didn\'t open? Use the url below to sign in:\r\n',
    REAL_URL.slice(0, 40),
    REAL_URL.slice(40),
    '\r\n ████ ████\r\n',
  ];
  for (const chunk of stream) parser.write(chunk);
  assert.equal(parser.state, LOGIN_STATES.URL_READY);
  assert.equal(parser.authorizationUrl, REAL_URL);
});

test('login parser ignores unrelated URLs and qr art before the auth url shape', () => {
  const parser = createLoginStreamParser();
  parser.write('Select login method:');
  parser.write('Generating login URL...');
  parser.write('Waiting for auth...');
  // Web UI loopback + docs links must NOT be picked up as the auth URL
  parser.write('http://127.0.0.1:55576 https://www.codebuddy.ai/docs/cli ████ ██ ████\r\n');
  assert.equal(parser.state, LOGIN_STATES.WAITING_AUTH);
  assert.equal(parser.authorizationUrl, null);
  parser.write(REAL_URL + '\r\n');
  assert.equal(parser.authorizationUrl, REAL_URL);
});

test('login parser tolerates junk input and never throws', () => {
  const parser = createLoginStreamParser();
  parser.write('');
  parser.write(undefined);
  parser.write(Buffer.from('binary-ish \x00\x01').toString('latin1'));
  assert.equal(parser.state, LOGIN_STATES.DETECTING);
});

test('default login method index is Chinese Site (first option)', () => {
  assert.equal(DEFAULT_LOGIN_METHOD_INDEX, 0);
});

test('AUTH_URL_RE shape only matches platform=CLI login urls', () => {
  assert.match(REAL_URL, AUTH_URL_RE);
  assert.doesNotMatch('https://copilot.tencent.com/other?x=1', AUTH_URL_RE);
  assert.doesNotMatch('https://example.com/login?platform=WEB&state=1', AUTH_URL_RE);
});
