'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  isCodebuddyAuthUrl,
  createCodebuddyAuthWindowOpener,
} = require('../packages/agent/electron/codebuddy/authWindow');

// ---------------------------------------------------------------------------
// A. isCodebuddyAuthUrl：白名单域校验（无地址栏受控窗口，防钓鱼）
// ---------------------------------------------------------------------------

test('accepts the real authorization URL shape (copilot.tencent.com/login)', () => {
  assert.equal(
    isCodebuddyAuthUrl('https://copilot.tencent.com/login?platform=CLI&state=abc123&version=2.185.0'),
    true,
  );
});

test('accepts https hosts under the whitelisted suffixes', () => {
  assert.equal(isCodebuddyAuthUrl('https://tencent.sso.codebuddy.cn/v2'), true);
  assert.equal(isCodebuddyAuthUrl('https://login.tencent.com/x'), true);
  assert.equal(isCodebuddyAuthUrl('https://auth.codebuddy.cn/y'), true);
});

test('rejects http, non-whitelisted hosts, and malformed input', () => {
  assert.equal(isCodebuddyAuthUrl('http://copilot.tencent.com/login'), false);
  assert.equal(isCodebuddyAuthUrl('https://evil.example.com/login?state=x'), false);
  assert.equal(isCodebuddyAuthUrl('https://copilot.tencent.com.evil.io/login'), false);
  assert.equal(isCodebuddyAuthUrl('not-a-url'), false);
  assert.equal(isCodebuddyAuthUrl('ftp://copilot.tencent.com/x'), false);
  assert.equal(isCodebuddyAuthUrl(''), false);
  assert.equal(isCodebuddyAuthUrl(null), false);
  assert.equal(isCodebuddyAuthUrl(undefined), false);
  assert.equal(isCodebuddyAuthUrl(12345), false);
});

test('rejects bare whitelisted-suffix lookalike hosts without a subdomain', () => {
  // host 恰为 ".tencent.com" 本体不存在，但校验必须要求子域前缀
  assert.equal(isCodebuddyAuthUrl('https://.tencent.com/'), false);
});

// ---------------------------------------------------------------------------
// B. createCodebuddyAuthWindowOpener：单例复用 + 拒绝时不开窗 + parent 挂载
// ---------------------------------------------------------------------------

function makeMockBrowserWindow() {
  const created = [];
  class MockBrowserWindow {
    constructor(options) {
      this.options = options;
      this.loadedUrls = [];
      this.shown = 0;
      this.closed = false;
      this.destroyed = false;
      this.handlers = {};
      created.push(this);
    }
    loadURL(url) { this.loadedUrls.push(url); }
    isMinimized() { return false; }
    isDestroyed() { return this.destroyed; }
    show() { this.shown += 1; }
    focus() {}
    setMenu() {}
    close() { this.closed = true; this.destroyed = true; this.emit('closed'); }
    on(ev, fn) { this.handlers[ev] = fn; }
    emit(ev) { if (this.handlers[ev]) this.handlers[ev](); }
  }
  return { MockBrowserWindow, created };
}

test('opener rejects untrusted URLs without creating a window', () => {
  const { MockBrowserWindow, created } = makeMockBrowserWindow();
  const { openCodebuddyAuthWindow: open } = createCodebuddyAuthWindowOpener({ BrowserWindow: MockBrowserWindow });

  const result = open('https://evil.example.com/login');
  assert.deepEqual(result, { ok: false, reason: 'untrusted_url' });
  assert.equal(created.length, 0);
});

test('opener creates one sandboxed window and reuses it for a second URL', () => {
  const { MockBrowserWindow, created } = makeMockBrowserWindow();
  const { openCodebuddyAuthWindow: open } = createCodebuddyAuthWindowOpener({ BrowserWindow: MockBrowserWindow });

  const first = open('https://copilot.tencent.com/login?platform=CLI&state=a');
  assert.equal(first.ok, true);
  assert.equal(first.reused, false);
  assert.equal(created.length, 1);
  // 外部授权页必须收紧：不挂 node，沙箱开启
  assert.equal(created[0].options.webPreferences.nodeIntegration, false);
  assert.equal(created[0].options.webPreferences.sandbox, true);
  assert.equal(created[0].options.webPreferences.contextIsolation, true);

  const second = open('https://copilot.tencent.com/login?platform=CLI&state=b');
  assert.equal(second.ok, true);
  assert.equal(second.reused, true);
  assert.equal(created.length, 1, 'singleton window reused');
  assert.deepEqual(created[0].loadedUrls, [
    'https://copilot.tencent.com/login?platform=CLI&state=a',
    'https://copilot.tencent.com/login?platform=CLI&state=b',
  ]);
  assert.equal(created[0].shown, 2);
});

test('opener creates a fresh window after the previous one is closed', () => {
  const { MockBrowserWindow, created } = makeMockBrowserWindow();
  const { openCodebuddyAuthWindow: open } = createCodebuddyAuthWindowOpener({ BrowserWindow: MockBrowserWindow });

  open('https://copilot.tencent.com/login?state=1');
  created[0].destroyed = true;
  created[0].emit('closed');

  const next = open('https://copilot.tencent.com/login?state=2');
  assert.equal(next.ok, true);
  assert.equal(next.reused, false);
  assert.equal(created.length, 2);
});

// ---------------------------------------------------------------------------
// C. parent 挂载（主窗口非模态子窗口）与 closeAuthWindow（登录成功自动关窗）
// ---------------------------------------------------------------------------

test('opener attaches the injected parent window as a non-modal child', () => {
  const { MockBrowserWindow, created } = makeMockBrowserWindow();
  const mainWindow = { isDestroyed: () => false };
  const { openCodebuddyAuthWindow: open } = createCodebuddyAuthWindowOpener({
    BrowserWindow: MockBrowserWindow,
    getParentWindow: () => mainWindow,
  });

  open('https://copilot.tencent.com/login?state=1');

  assert.equal(created.length, 1);
  assert.equal(created[0].options.parent, mainWindow);
  assert.equal('modal' in created[0].options, false, 'non-modal: no modal option set');
});

test('opener degrades to a standalone window when parent is destroyed or absent', () => {
  const { MockBrowserWindow, created } = makeMockBrowserWindow();
  const deadWindow = { isDestroyed: () => true };
  const { openCodebuddyAuthWindow: open } = createCodebuddyAuthWindowOpener({
    BrowserWindow: MockBrowserWindow,
    getParentWindow: () => deadWindow,
  });
  open('https://copilot.tencent.com/login?state=1');
  assert.equal(created[0].options.parent, undefined);

  const { openCodebuddyAuthWindow: open2 } = createCodebuddyAuthWindowOpener({
    BrowserWindow: MockBrowserWindow,
    getParentWindow: () => { throw new Error('main window gone'); },
  });
  open2('https://copilot.tencent.com/login?state=2');
  assert.equal(created[1].options.parent, undefined);
});

test('closeAuthWindow closes the singleton and the next open creates a new window', () => {
  const { MockBrowserWindow, created } = makeMockBrowserWindow();
  const { openCodebuddyAuthWindow: open, closeCodebuddyAuthWindow: close } = createCodebuddyAuthWindowOpener({
    BrowserWindow: MockBrowserWindow,
  });

  open('https://copilot.tencent.com/login?state=1');
  assert.equal(created.length, 1);

  close();
  assert.equal(created[0].closed, true, 'window.close() invoked');
  assert.equal(created[0].destroyed, true);

  const next = open('https://copilot.tencent.com/login?state=2');
  assert.equal(next.reused, false);
  assert.equal(created.length, 2);
});

test('closeAuthWindow is a safe no-op when no window is open', () => {
  const { MockBrowserWindow, created } = makeMockBrowserWindow();
  const { closeCodebuddyAuthWindow: close } = createCodebuddyAuthWindowOpener({ BrowserWindow: MockBrowserWindow });

  assert.doesNotThrow(() => close());
  assert.equal(created.length, 0);
});

console.log('codebuddy auth window test passed');
