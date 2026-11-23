'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  isCodebuddyAuthUrl,
  createCodebuddyAuthWindowOpener,
  AUTH_SESSION_PARTITION,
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

/** 可记录的 webContents：事件监听（支持多 handler / 两种事件形态）+ window.open 处理器 */
function makeMockWebContents() {
  const handlers = {};
  return {
    handlers,
    windowOpenHandler: null,
    on(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); },
    /** 旧形态：位置参数 (event, url, isInPlace, isMainFrame, ...) */
    emitLegacy(ev, url, isMainFrame = true) {
      const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      for (const fn of handlers[ev] || []) fn(event, url, false, isMainFrame, 1, 2);
      return event;
    },
    /** Electron ≥33 形态：参数只在 event 对象上 */
    emitModern(ev, url, isMainFrame = true) {
      const event = { url, isMainFrame, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      for (const fn of handlers[ev] || []) fn(event);
      return event;
    },
    setWindowOpenHandler(fn) { this.windowOpenHandler = fn; },
  };
}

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
      this.webContents = makeMockWebContents();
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
    emit(ev, ...args) { if (this.handlers[ev]) this.handlers[ev](...args); }
  }
  return { MockBrowserWindow, created };
}

/** 假的 electron.session：记录 fromPartition 的调用，返回可查询已注册权限处理器的 session */
function makeMockSession() {
  const partitionsRequested = [];
  const permissionRequestHandler = { current: null };
  const permissionCheckHandler = { current: null };
  const authSession = {
    setPermissionRequestHandler(fn) { permissionRequestHandler.current = fn; },
    setPermissionCheckHandler(fn) { permissionCheckHandler.current = fn; },
  };
  return {
    partitionsRequested,
    permissionRequestHandler,
    permissionCheckHandler,
    fromPartition(name) {
      partitionsRequested.push(name);
      return authSession;
    },
  };
}

function makeMockShell() {
  const opened = [];
  return { opened, shell: { openExternal(url) { opened.push(url); } } };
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

// ---------------------------------------------------------------------------
// D. 加固（上线前审查 D1）：内存 partition / 权限全拒 / 导航只放 https / 弹窗改道 / 标题固定
// ---------------------------------------------------------------------------

const AUTH_URL = 'https://copilot.tencent.com/login?platform=CLI&state=a';

function makeHardenedOpener() {
  const { MockBrowserWindow, created } = makeMockBrowserWindow();
  const mockSession = makeMockSession();
  const { shell: mockShell, opened } = makeMockShell();
  const opener = createCodebuddyAuthWindowOpener({
    BrowserWindow: MockBrowserWindow,
    session: mockSession,
    shell: mockShell,
  });
  return { created, mockSession, opened, ...opener };
}

test('D1: the auth window lives in a dedicated in-memory partition (never persist:, never the default session)', () => {
  const { created, mockSession, openCodebuddyAuthWindow: open } = makeHardenedOpener();

  open(AUTH_URL);

  const partition = created[0].options.webPreferences.partition;
  assert.equal(partition, AUTH_SESSION_PARTITION);
  assert.equal(String(partition).startsWith('persist:'), false, 'in-memory session: no persist: prefix');
  assert.equal(partition === '', false, 'never the default session (empty partition)');
  // 权限处理器必须挂在同一个专用 partition 上
  assert.deepEqual(mockSession.partitionsRequested, [AUTH_SESSION_PARTITION]);
});

test('D1: opener still works (and skips session hardening) when the session module is not injected', () => {
  const { MockBrowserWindow, created } = makeMockBrowserWindow();
  const { openCodebuddyAuthWindow: open } = createCodebuddyAuthWindowOpener({ BrowserWindow: MockBrowserWindow });

  const result = open(AUTH_URL);

  assert.equal(result.ok, true);
  assert.equal(created[0].options.webPreferences.partition, AUTH_SESSION_PARTITION);
});

test('D1: the auth session denies every permission request and permission check', () => {
  const { openCodebuddyAuthWindow: open, mockSession } = makeHardenedOpener();

  open(AUTH_URL);

  const requestHandler = mockSession.permissionRequestHandler.current;
  const checkHandler = mockSession.permissionCheckHandler.current;
  assert.equal(typeof requestHandler, 'function', 'setPermissionRequestHandler registered');
  assert.equal(typeof checkHandler, 'function', 'setPermissionCheckHandler registered');

  for (const permission of ['media', 'geolocation', 'notifications', 'clipboard-read', 'openExternal', 'unknown-future-permission']) {
    let decision = 'unset';
    requestHandler({}, permission, (granted) => { decision = granted; });
    assert.equal(decision, false, `permission request "${permission}" denied`);
    assert.equal(checkHandler({}, permission, 'unknown', {}), false, `permission check "${permission}" denied`);
  }
});

test('D1: reusing the window re-arms the permission handlers on the same partition (idempotent)', () => {
  const { openCodebuddyAuthWindow: open, created, mockSession } = makeHardenedOpener();

  open(AUTH_URL);
  open('https://copilot.tencent.com/login?state=b');

  assert.equal(created.length, 1, 'still a singleton');
  assert.equal(mockSession.permissionRequestHandler.current instanceof Function, true);
  assert.equal(mockSession.permissionCheckHandler.current instanceof Function, true);
});

test('D1: in-window navigation is https-only — any https host passes, non-https is blocked (no domain filter)', () => {
  const { openCodebuddyAuthWindow: open, created } = makeHardenedOpener();
  open(AUTH_URL);
  const contents = created[0].webContents;

  // 第三方登录会经过非白名单域：只要是 https 就放行
  assert.equal(contents.emitLegacy('will-navigate', 'https://open.weixin.qq.com/connect/qrconnect?appid=x').defaultPrevented, false);
  assert.equal(contents.emitLegacy('will-navigate', 'https://login.qq.com/?x=1').defaultPrevented, false);
  assert.equal(contents.emitLegacy('will-navigate', 'https://graph.qq.com/oauth2.0/authorize').defaultPrevented, false);

  for (const blocked of [
    'http://copilot.tencent.com/login',
    'http://neverssl.com/',
    'file:///C:/Windows/win.ini',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'ms-settings:',
    'not-a-url',
    '',
  ]) {
    assert.equal(contents.emitLegacy('will-navigate', blocked).defaultPrevented, true, `blocked: ${blocked}`);
  }
});

test('D1: https-only navigation guard honours both the legacy and the Electron ≥33 event shapes', () => {
  const { openCodebuddyAuthWindow: open, created } = makeHardenedOpener();
  open(AUTH_URL);
  const contents = created[0].webContents;

  // 新形态：只有 event.url
  assert.equal(contents.emitModern('will-navigate', 'https://copilot.tencent.com/callback').defaultPrevented, false);
  assert.equal(contents.emitModern('will-navigate', 'http://copilot.tencent.com/callback').defaultPrevented, true);
  // 子框架（isMainFrame:false）同样不得离开 https
  assert.equal(contents.emitModern('will-navigate', 'http://evil.example.com/frame', false).defaultPrevented, true);
});

test('D1: server redirects inside the window are held to the same https-only rule', () => {
  const { openCodebuddyAuthWindow: open, created } = makeHardenedOpener();
  open(AUTH_URL);
  const contents = created[0].webContents;

  assert.equal(contents.emitLegacy('will-redirect', 'https://login.tencent.com/sso?next=/x').defaultPrevented, false);
  assert.equal(contents.emitLegacy('will-redirect', 'http://copilot.tencent.com/downgrade').defaultPrevented, true);
  assert.equal(contents.emitModern('will-redirect', 'http://copilot.tencent.com/downgrade').defaultPrevented, true);
});

test('D1: popups are always denied — https goes to the system browser, anything else is dropped', () => {
  const { openCodebuddyAuthWindow: open, created, opened } = makeHardenedOpener();
  open(AUTH_URL);
  const handler = created[0].webContents.windowOpenHandler;

  assert.equal(typeof handler, 'function', 'setWindowOpenHandler registered');
  assert.deepEqual(handler({ url: 'https://open.weixin.qq.com/connect/qrconnect?appid=x', disposition: 'popup' }), { action: 'deny' });
  assert.deepEqual(opened, ['https://open.weixin.qq.com/connect/qrconnect?appid=x']);

  for (const dropped of ['file:///C:/Windows/win.ini', 'javascript:alert(1)', 'http://evil.example.com/', '']) {
    assert.deepEqual(handler({ url: dropped, disposition: 'popup' }), { action: 'deny' }, `denied: ${dropped}`);
  }
  assert.deepEqual(handler({}), { action: 'deny' }, 'missing url object still denied');
  assert.equal(opened.length, 1, 'only the https popup reached the system browser');
});

test('D1: window.open guard degrades safely when shell is not injected', () => {
  const { MockBrowserWindow, created } = makeMockBrowserWindow();
  const { openCodebuddyAuthWindow: open } = createCodebuddyAuthWindowOpener({
    BrowserWindow: MockBrowserWindow,
    session: makeMockSession(),
  });
  open(AUTH_URL);
  const handler = created[0].webContents.windowOpenHandler;

  assert.deepEqual(handler({ url: 'https://open.weixin.qq.com/x' }), { action: 'deny' });
  assert.deepEqual(handler({ url: 'file:///C:/Windows/win.ini' }), { action: 'deny' });
});

test('D1: page title changes are ignored so the chromeless window keeps its trusted title', () => {
  const { openCodebuddyAuthWindow: open, created } = makeHardenedOpener();
  open(AUTH_URL);

  assert.equal(created[0].options.title, 'CodeBuddy 登录');
  const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  created[0].emit('page-title-updated', event, 'Windows 安全中心');
  assert.equal(event.defaultPrevented, true);
});

test('D1: hardening is re-applied to a window opened after the previous one was closed', () => {
  const { openCodebuddyAuthWindow: open, created } = makeHardenedOpener();
  open(AUTH_URL);
  created[0].destroyed = true;
  created[0].emit('closed');

  open('https://copilot.tencent.com/login?state=2');

  assert.equal(created.length, 2);
  assert.equal(typeof created[1].webContents.windowOpenHandler, 'function');
  assert.equal(created[1].webContents.emitLegacy('will-navigate', 'http://x.example.com/').defaultPrevented, true);
});

console.log('codebuddy auth window test passed');
