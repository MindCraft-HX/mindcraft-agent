import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import {
  JUMP_TO_SESSION_EVENT,
  _resetDesktopNotificationDedupeForTest,
  buildNotificationEventKey,
  cleanNotificationSummaryText,
  extractLatestTurnSummary,
  formatPermissionSummary,
  isAgentSessionRouteHash,
  resolveNotificationProjectName,
  sendAgentDesktopNotification,
  shouldShowDesktopNotification,
} from '../packages/agent/src/components/agentCommon/utils/desktopNotification.mjs'
import {
  _resetLiveAppPreferencesForTest,
  setLiveAppPreferences,
} from '../packages/agent/src/settings/appPreferences.mjs'
import { loadLocales, loadSfc, renderComponent, translateWith } from './helpers/sfc-ssr.mjs'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')

const {
  createDesktopToastManager,
  sanitizeToastPayload,
  computeToastWindowBounds,
  escapeToastText,
  TOAST_WINDOW_WIDTH,
} = require('../electron/desktopToastWindow.js')
const { CORE_CHANNELS } = require('../packages/agent/shared/ipcChannels.js')

test('resolveNotificationProjectName prioritizes real cwd folder name and never leaks "新项目"', () => {
  assert.equal(
    resolveNotificationProjectName({ cwd: 'D:\\workspace\\gaotongfont-web', projectName: '新项目' }),
    'gaotongfont-web',
  )
  assert.equal(
    resolveNotificationProjectName({ cwd: '/Users/dev/mindcraft-agent/', projectName: 'New Project' }),
    'mindcraft-agent',
  )
  assert.equal(
    resolveNotificationProjectName({ cwd: '', projectName: '新项目' }),
    '',
  )
  assert.equal(
    resolveNotificationProjectName({ cwd: '', projectName: 'New Project' }),
    '',
  )
  assert.equal(
    resolveNotificationProjectName({ cwd: '', projectName: '未选择文件夹' }),
    '',
  )
  assert.equal(
    resolveNotificationProjectName({ cwd: '', projectName: 'CustomWorkspace' }),
    'CustomWorkspace',
  )
})

test('shouldShowDesktopNotification fires when unfocused OR when focused on a different session/agent/route/settings', () => {
  // Focused + actively viewing this exact session in CodeHub -> suppress (do not disturb)
  assert.equal(
    shouldShowDesktopNotification({
      desktopNotificationEnabled: true,
      isBackgroundSession: false,
      agentKey: 'claudeCode',
      activeAgentKey: 'claudeCode',
      routeHash: '#/main/codeHub',
      isSettingsOverlayOpen: false,
      documentHidden: false,
      windowFocused: true,
    }),
    false,
  )

  // ① Window unfocused -> MUST fire
  assert.equal(
    shouldShowDesktopNotification({
      desktopNotificationEnabled: true,
      isBackgroundSession: false,
      windowFocused: false,
      documentHidden: false,
    }),
    true,
  )

  // ① Window minimized / hidden to tray -> MUST fire
  assert.equal(
    shouldShowDesktopNotification({
      desktopNotificationEnabled: true,
      isBackgroundSession: false,
      windowFocused: true,
      documentHidden: true,
    }),
    true,
  )

  // ② Window focused, but background session / subsession finished -> MUST fire
  assert.equal(
    shouldShowDesktopNotification({
      desktopNotificationEnabled: true,
      isBackgroundSession: true,
      agentKey: 'claudeCode',
      activeAgentKey: 'claudeCode',
      routeHash: '#/main/codeHub',
      windowFocused: true,
      documentHidden: false,
    }),
    true,
  )

  // ② Window focused, user switched to another agent tab -> MUST fire
  assert.equal(
    shouldShowDesktopNotification({
      desktopNotificationEnabled: true,
      isBackgroundSession: false,
      agentKey: 'claudeCode',
      activeAgentKey: 'antigravity',
      routeHash: '#/main/codeHub',
      windowFocused: true,
      documentHidden: false,
    }),
    true,
  )

  // ② Window focused, user is on Home page or Settings overlay -> MUST fire
  assert.equal(
    shouldShowDesktopNotification({
      desktopNotificationEnabled: true,
      isBackgroundSession: false,
      routeHash: '#/main/home',
      windowFocused: true,
      documentHidden: false,
    }),
    true,
  )
  assert.equal(
    shouldShowDesktopNotification({
      desktopNotificationEnabled: true,
      isBackgroundSession: false,
      routeHash: '#/main/codeHub',
      isSettingsOverlayOpen: true,
      windowFocused: true,
      documentHidden: false,
    }),
    true,
  )

  // Disabled in preferences -> suppressed unless preview force=true
  assert.equal(
    shouldShowDesktopNotification({
      desktopNotificationEnabled: false,
      windowFocused: false,
    }),
    false,
  )
  assert.equal(
    shouldShowDesktopNotification({
      desktopNotificationEnabled: false,
      force: true,
      windowFocused: true,
    }),
    true,
  )

  assert.equal(isAgentSessionRouteHash('#/main/codeHub'), true)
  assert.equal(isAgentSessionRouteHash('#/main/claudeCode'), true)
  assert.equal(isAgentSessionRouteHash('#/main/home'), false)
  assert.equal(isAgentSessionRouteHash('#/main/pluginMarket'), false)
})

test('concurrent multi-subsession completions never swallow each other while same turn/requestId is idempotently deduped', async () => {
  _resetDesktopNotificationDedupeForTest()
  _resetLiveAppPreferencesForTest()

  const prevWindow = globalThis.window
  const prevDoc = globalThis.document
  const pushed = []
  const jumped = []
  let clickHandler = null
  let jumpedLocal = 0

  try {
    setLiveAppPreferences({ desktopNotificationEnabled: true }, { persistLocal: false, applyCss: false, emitEvent: false })
    // Window IS focused in foreground, user is watching commander session while two worker subsessions finish simultaneously!
    globalThis.document = {
      hidden: false,
      hasFocus: () => true,
      querySelector: (sel) => (sel.includes('cc-theme-') ? { className: 'cc-theme-blue' } : null),
    }
    globalThis.window = {
      __mindcraftActiveAgentKey: 'claudeCode',
      location: { hash: '#/main/codeHub' },
      electronAPI: {
        showDesktopToast: (payload) => {
          const id = `toast-${pushed.length + 1}`
          pushed.push({ id, payload })
          return Promise.resolve({ ok: true, id })
        },
        onDesktopToastClicked: (cb) => {
          clickHandler = cb
          return () => { clickHandler = null }
        },
      },
      dispatchEvent: (ev) => {
        if (ev.type === JUMP_TO_SESSION_EVENT) jumped.push(ev.detail)
      },
    }

    // Worker A and Worker B complete at the exact same millisecond (now = 5000)
    const sentA = sendAgentDesktopNotification({
      kind: 'done',
      agentKey: 'claudeCode',
      agentTitle: 'Claude Code',
      cwd: 'D:/repos/gaotongfont-web',
      projectName: '新项目',
      sessionTitle: '子会话A-接口联调',
      summaryText: '已完成全部接口契约联调',
      projectId: 'proj-1',
      chatId: 'chat-a',
      chatKey: 'session-worker-a',
      runId: 'run-a-1',
      isBackgroundSession: true,
      now: () => 5000,
      onJump: () => { jumpedLocal += 1 },
    })
    const sentB = sendAgentDesktopNotification({
      kind: 'done',
      agentKey: 'claudeCode',
      agentTitle: 'Claude Code',
      cwd: 'D:/repos/gaotongfont-web',
      projectName: '新项目',
      sessionTitle: '子会话B-单元测试',
      summaryText: '新增 18 条回归测试全部通过',
      projectId: 'proj-1',
      chatId: 'chat-b',
      chatKey: 'session-worker-b',
      runId: 'run-b-1',
      isBackgroundSession: true,
      now: () => 5000,
    })

    assert.equal(sentA, true)
    assert.equal(sentB, true)
    assert.equal(pushed.length, 2, 'both concurrent subsessions must be delivered without debounce swallowing')
    assert.equal(pushed[0].payload.projectName, 'gaotongfont-web', 'must replace 新项目 with cwd basename')
    assert.equal(pushed[0].payload.theme, 'blue', 'must detect current MindCraft theme')
    assert.notEqual(pushed[0].payload.eventKey, pushed[1].payload.eventKey)

    // Exact duplicate of Worker A's same turn at 5200ms is suppressed
    const dupA = sendAgentDesktopNotification({
      kind: 'done',
      agentKey: 'claudeCode',
      chatKey: 'session-worker-a',
      runId: 'run-a-1',
      isBackgroundSession: true,
      now: () => 5200,
    })
    assert.equal(dupA, false)
    assert.equal(pushed.length, 2)

    // Two distinct permission requests on the same session within 100ms both fire
    const perm1 = sendAgentDesktopNotification({
      kind: 'ask',
      subKind: 'permission',
      agentKey: 'antigravity',
      chatKey: 'agy-sess-1',
      requestId: 'perm-req-1',
      isBackgroundSession: true,
      now: () => 5300,
    })
    const perm2 = sendAgentDesktopNotification({
      kind: 'ask',
      subKind: 'permission',
      agentKey: 'antigravity',
      chatKey: 'agy-sess-1',
      requestId: 'perm-req-2',
      isBackgroundSession: true,
      now: () => 5350,
    })
    assert.equal(perm1, true)
    assert.equal(perm2, true)
    assert.equal(pushed.length, 4)

    // Allow Promise.resolve().then(...) to register jump callback
    await new Promise(r => setTimeout(r, 10))
    assert.equal(typeof clickHandler, 'function')
    clickHandler({
      toastId: 'toast-1',
      agentKey: 'claudeCode',
      projectId: 'proj-1',
      cwd: 'D:/repos/gaotongfont-web',
      chatId: 'chat-a',
      chatKey: 'session-worker-a',
    })
    assert.equal(jumpedLocal, 1)
    assert.deepEqual(jumped, [{
      agentKey: 'claudeCode',
      projectId: 'proj-1',
      cwd: 'D:/repos/gaotongfont-web',
      chatId: 'chat-a',
      chatKey: 'session-worker-a',
    }])
  } finally {
    globalThis.window = prevWindow
    globalThis.document = prevDoc
    _resetDesktopNotificationDedupeForTest()
    _resetLiveAppPreferencesForTest()
  }
})

test('summary helpers clean markdown/system tags and format permission tool details', () => {
  const summary = extractLatestTurnSummary([
    { role: 'user', text: '优化一下 VPN 速度' },
    {
      role: 'assistant',
      text: '<system-reminder>secret internal context</system-reminder>\n## 优化结果\n已完成 **WireGuard MTU** 与分流策略调整，`延迟`降低 38%。',
    },
  ], 'done')
  assert.equal(summary.includes('system-reminder'), false)
  assert.ok(summary.includes('优化结果：已完成 WireGuard MTU 与分流策略调整'))

  const permSummary = formatPermissionSummary({
    toolName: 'Bash',
    bashCmd: 'npm run build',
    isZh: true,
  })
  assert.equal(permSummary, '请求执行 Bash：npm run build')

  assert.equal(
    buildNotificationEventKey({ kind: 'ask', agentKey: 'claudeCode', chatKey: 's1', requestId: 'r9' }),
    'ask::claudeCode::s1::r9',
  )
  assert.equal(cleanNotificationSummaryText('### Title\nFirst sentence here.'), 'Title：First sentence here.')
})

test('createDesktopToastManager lazy-creates non-focusable auxiliary window, stacks/dedupes, routes click wake, and destroys cleanly', () => {
  const createdWindows = []
  const ipcHandlers = new Map()
  const ipcListeners = new Map()
  let currentTheme = 'brown'
  let nowTs = 10000

  const mainSent = []
  const mainWin = {
    isDestroyed: () => false,
    isMinimized: () => true,
    isVisible: () => false,
    isAlwaysOnTop: () => false,
    restored: 0,
    shown: 0,
    focused: 0,
    restore() { this.restored += 1 },
    show() { this.shown += 1 },
    moveTop() {},
    setAlwaysOnTop() {},
    focus() { this.focused += 1 },
    webContents: {
      id: 1,
      isDestroyed: () => false,
      send: (ch, payload) => mainSent.push([ch, payload]),
    },
  }

  class FakeBrowserWindow {
    static fromWebContents(wc) {
      return wc === mainWin.webContents ? mainWin : null
    }
    constructor(opts) {
      this.opts = opts
      this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height }
      this.visible = false
      this.destroyed = false
      this.shownInactiveCount = 0
      this.focusCount = 0
      this.sent = []
      this._events = new Map()
      this.webContents = {
        id: 99,
        isDestroyed: () => this.destroyed,
        send: (ch, data) => this.sent.push([ch, data]),
        on: () => {},
        setWindowOpenHandler: () => {},
      }
      createdWindows.push(this)
    }
    isDestroyed() { return this.destroyed }
    isVisible() { return this.visible }
    setMenu() {}
    setAlwaysOnTop(flag, level) { this.alwaysOnTop = [flag, level] }
    setVisibleOnAllWorkspaces() {}
    setBounds(b) { this.bounds = { ...b } }
    loadFile(p) { this.loadedFile = p; return Promise.resolve() }
    showInactive() { this.visible = true; this.shownInactiveCount += 1 }
    show() { this.focusCount += 1 }
    focus() { this.focusCount += 1 }
    hide() { this.visible = false }
    destroy() {
      this.destroyed = true
      this.visible = false
      const fn = this._events.get('closed')
      if (fn) fn()
    }
    on(ev, fn) { this._events.set(ev, fn) }
  }

  const manager = createDesktopToastManager({
    BrowserWindow: FakeBrowserWindow,
    screen: {
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }),
      on: () => {},
      removeListener: () => {},
    },
    ipcMain: {
      handle: (ch, fn) => ipcHandlers.set(ch, fn),
      on: (ch, fn) => ipcListeners.set(ch, fn),
    },
    getMainWindow: () => mainWin,
    getTheme: () => currentTheme,
    now: () => nowTs,
  })
  manager.registerIpc()

  // CRITICAL for E2E: startup MUST NOT pre-create any BrowserWindow!
  assert.equal(createdWindows.length, 0)
  assert.equal(manager.hasWindow(), false)

  // First notification lazily creates the auxiliary non-focusable toast window
  const r1 = ipcHandlers.get(CORE_CHANNELS.DESKTOP_TOAST_SHOW)(
    { sender: mainWin.webContents },
    {
      kind: 'done',
      agentKey: 'claudeCode',
      agentTitle: 'Claude Code',
      projectName: 'mindcraft-agent',
      sessionTitle: 'VPN速度优化',
      statusLabel: '✓ 任务已完成',
      summaryText: '已完成配置优化',
      projectId: 'p1',
      chatId: 'c1',
      chatKey: 'sess-1',
      eventKey: 'done::claudeCode::sess-1::turn-1',
    },
  )
  assert.equal(r1.ok, true)
  assert.equal(createdWindows.length, 1)

  const toastWin = createdWindows[0]
  assert.equal(toastWin.__mindcraftAuxiliaryWindow, true)
  assert.equal(toastWin.opts.focusable, false, 'toast window must never steal typing focus')
  assert.equal(toastWin.opts.frame, false)
  assert.equal(toastWin.opts.transparent, true)
  assert.equal(toastWin.opts.hasShadow, false)
  assert.equal(toastWin.opts.thickFrame, false)
  assert.equal(toastWin.opts.skipTaskbar, true)
  assert.equal(toastWin.opts.webPreferences.nodeIntegration, false)
  assert.equal(toastWin.opts.webPreferences.contextIsolation, true)
  assert.equal(toastWin.opts.webPreferences.sandbox, true)
  assert.deepEqual(toastWin.alwaysOnTop, [true, 'pop-up-menu'])

  // Duplicate eventKey in main is rejected
  const dup = manager.showToast({
    kind: 'done',
    eventKey: 'done::claudeCode::sess-1::turn-1',
  }, mainWin.webContents)
  assert.equal(dup.ok, false)
  assert.equal(dup.reason, 'duplicate')

  // Simulate toast renderer handshake ready -> flushes theme + card and calls showInactive()
  const onAction = ipcListeners.get(CORE_CHANNELS.DESKTOP_TOAST_ACTION)
  onAction({ sender: toastWin.webContents }, { action: 'ready' })
  assert.equal(toastWin.visible, true)
  assert.equal(toastWin.shownInactiveCount, 1)
  assert.equal(toastWin.focusCount, 0, 'must never call focus() on toast window')
  assert.equal(toastWin.sent[0][0], CORE_CHANNELS.DESKTOP_TOAST_THEME)
  assert.deepEqual(toastWin.sent[0][1], { theme: 'brown' })
  assert.equal(toastWin.sent[1][0], CORE_CHANNELS.DESKTOP_TOAST_PUSH)
  assert.equal(toastWin.sent[1][1].durationMs, 5500)

  // Live theme switch pushes new theme immediately
  assert.equal(manager.setTheme('light'), true)
  assert.deepEqual(toastWin.sent[2], [CORE_CHANNELS.DESKTOP_TOAST_THEME, { theme: 'light' }])

  // Clicking the card wakes main window and sends DESKTOP_TOAST_CLICKED back to renderer
  onAction({ sender: toastWin.webContents }, { action: 'click', id: r1.id })
  assert.equal(mainWin.restored, 1)
  assert.ok(mainWin.shown >= 1)
  assert.ok(mainWin.focused >= 1)
  assert.equal(mainSent.length, 1)
  assert.equal(mainSent[0][0], CORE_CHANNELS.DESKTOP_TOAST_CLICKED)
  assert.equal(mainSent[0][1].chatKey, 'sess-1')
  assert.equal(mainSent[0][1].projectId, 'p1')

  // Queue empty -> hides window immediately (0 idle CPU, window reused next time)
  onAction({ sender: toastWin.webContents }, { action: 'resize', height: 0, visibleCount: 0 })
  assert.equal(toastWin.visible, false)
  assert.equal(manager.hasWindow(), true)

  // Main window closed -> destroys toast window so app can quit cleanly
  manager.closeWindow()
  assert.equal(toastWin.destroyed, true)
  assert.equal(manager.hasWindow(), false)
})

test('XSS sanitization, bounds calculation, AUMID setup, and preload channel parity', () => {
  const escaped = escapeToastText('<img src=x onerror="alert(1)"> & \'test\'')
  assert.equal(escaped, '&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;test&#39;')

  const sanitized = sanitizeToastPayload({
    kind: 'ask',
    theme: 'invalid-theme',
    agentColor: 'red; background:url(javascript:alert(1))',
    agentTitle: 'Claude\u0000Code',
    sessionTitle: '<script>alert(1)</script>',
  }, { fallbackTheme: 'blue', id: 't-1' })
  assert.equal(sanitized.theme, 'blue')
  assert.equal(sanitized.agentColor, '', 'must reject non-hex CSS injection in agentColor')
  assert.equal(sanitized.agentTitle, 'Claude Code')
  assert.equal(sanitized.durationMs, 10000, 'ask notifications default to 10s')

  const bounds = computeToastWindowBounds({ x: 0, y: 0, width: 1920, height: 1040 }, 140)
  assert.equal(bounds.width, TOAST_WINDOW_WIDTH)
  assert.equal(bounds.height, 140)
  // Visual card right edge: bounds.x + bounds.width - 12(shadow gutter) = 1920 - 16
  assert.equal(bounds.x + bounds.width - 12, 1920 - 16)
  assert.equal(bounds.y + bounds.height - 12, 1040 - 16)

  // Static security audit of desktopToast.html: no innerHTML, strict CSP, no external network assets
  const html = fs.readFileSync(path.join(ROOT, 'electron', 'desktopToast.html'), 'utf8')
  assert.match(html, /Content-Security-Policy/)
  assert.doesNotMatch(html, /\.innerHTML\s*=/)
  assert.doesNotMatch(html.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, ''), /https?:\/\//)

  // Sandboxed preload inline channel parity with CORE_CHANNELS
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron', 'desktopToastPreload.js'), 'utf8')
  for (const key of ['DESKTOP_TOAST_ACTION', 'DESKTOP_TOAST_PUSH', 'DESKTOP_TOAST_THEME']) {
    assert.ok(
      preloadSrc.includes(`${key}: '${CORE_CHANNELS[key]}'`),
      `desktopToastPreload.js must inline ${key}: '${CORE_CHANNELS[key]}'`,
    )
  }

  // Main process sets AppUserModelId aligned with package.json build.appId
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8')
  assert.match(mainSrc, /app\.setAppUserModelId\(APP_USER_MODEL_ID\)/)
})

test('NotificationSoundSettings renders ▶ 预览通知卡 button alongside desktop notification toggle and triggers preview toast', async () => {
  const locales = loadLocales()
  const t = translateWith(locales, 'zh')
  const soundPresetsModule = await import('../packages/agent/src/components/agentCommon/utils/soundPresets.mjs')
  const previewCalls = []
  let exposedApi = null
  const { component: NotificationSoundSettings } = loadSfc(
    'packages/agent/src/components/agentCommon/components/NotificationSoundSettings.vue',
    'notification-sound-settings-preview-test',
    {
      'vue-i18n': {
        useI18n: () => ({ t }),
      },
      '../../../stores/useAppPreferencesStore.js': {
        useAppPreferencesStore: () => ({
          soundEnabled: true,
          soundVolume: 70,
          doneSoundPreset: 'bubble',
          askSoundPreset: 'bell',
          soundTriggerMode: 'background',
          desktopNotificationEnabled: true,
          flashTaskbarEnabled: true,
          updatePreferences: () => {},
          hydrateFromMain: () => {},
        }),
      },
      '../../../stores/claudeTheme.js': {
        useClaudeThemeStore: () => ({ theme: 'brown' }),
      },
      '../utils/soundPresets.mjs': soundPresetsModule,
      '../utils/notificationAudio.js': { playSoundPreset: () => Promise.resolve(true) },
      '../utils/desktopNotification.mjs': {
        sendAgentDesktopNotification: (opts) => {
          previewCalls.push(opts)
          return true
        },
      },
    },
  )
  const origSetup = NotificationSoundSettings.setup
  NotificationSoundSettings.setup = (props, ctx) => {
    return origSetup(props, {
      ...ctx,
      expose: (api) => {
        exposedApi = api
        ctx.expose?.(api)
      },
    })
  }
  const html = await renderComponent(NotificationSoundSettings, { embedded: true }, { locales })
  assert.match(html, /data-testid="desktop-notification-preview"/)
  assert.match(html, /预览通知卡/)
  assert.match(html, /data-testid="desktop-notification-toggle"/)

  assert.equal(typeof exposedApi?.previewDesktopToast, 'function')
  exposedApi.previewDesktopToast()
  exposedApi.previewDesktopToast()
  exposedApi.previewDesktopToast()
  assert.equal(previewCalls.length, 3)
  assert.deepEqual(previewCalls.map(c => c.kind), ['done', 'ask', 'error'])
  assert.ok(previewCalls.every(c => c.isPreview === true && c.theme === 'brown'))
})
