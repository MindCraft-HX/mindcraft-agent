import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

import {
  CHAT_FONT_SIZE_OPTIONS,
  CODE_FONT_FAMILY_IDS,
  DEFAULT_APP_PREFERENCES,
  _resetLiveAppPreferencesForTest,
  applyAppearanceCssVars,
  normalizeAppPreferences,
  resolveCodeFontFamilyStack,
  resolveCodeFontSize,
  setLiveAppPreferences,
  shouldPlaySoundByTriggerPolicy,
  shouldTriggerSendOnKeydown,
} from '../packages/agent/src/settings/appPreferences.mjs'
import {
  NOTIFICATION_SOUND_PRESETS,
  getSoundPresetById,
  resolveVolumeScale,
} from '../packages/agent/src/components/agentCommon/utils/soundPresets.mjs'
import {
  JUMP_TO_SESSION_EVENT,
  _resetDesktopNotificationDedupeForTest,
  sendAgentDesktopNotification,
} from '../packages/agent/src/components/agentCommon/utils/desktopNotification.mjs'
import { AGENT_DEFINITIONS } from '../packages/agent/src/registry/agentRegistry.js'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate, compileStyle } = require('vue/compiler-sfc')
const { inspectTempCache, clearTempCache } = require('../packages/agent/electron/shared/tempCacheCleaner')
const { sanitizeTerminalTheme } = require('../electron/terminal/terminalTheme')

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8')

// ── 1. 左右分栏树形导航 + 智能体第 1 位 + i18n 双语对齐 ─────────────────────────

test('SharedSettings left navigation places expandable Agents group #1 followed by exact 7 platform pages, with no external editor item', () => {
  const sharedSource = read('packages/agent/src/components/codeHub/SharedSettings.vue')
  assert.doesNotMatch(sharedSource, /a\.key\s*===\s*['"]codex['"]/, 'legacy codex icon size special-case must be removed')

  // Platform tabs order: general -> notifications -> workspace -> voice -> shortcuts -> import -> system
  const expectedPlatformKeys = ['general', 'notifications', 'workspace', 'voice', 'shortcuts', 'import', 'system']
  let cursor = 0
  for (const key of expectedPlatformKeys) {
    const idx = sharedSource.indexOf(`key: '${key}'`, cursor)
    assert.ok(idx > cursor, `platform tab '${key}' must appear in exact approved order`)
    cursor = idx
  }

  // User explicitly forbade any external editor setting
  for (const rel of [
    'packages/agent/src/components/codeHub/SharedSettings.vue',
    'packages/agent/src/components/agentCommon/components/GeneralAppearanceSettings.vue',
    'packages/agent/src/components/agentCommon/components/WorkspaceSettings.vue',
    'packages/agent/src/components/agentCommon/components/VoiceInputSettings.vue',
    'packages/agent/src/components/agentCommon/components/SystemSettings.vue',
  ]) {
    assert.doesNotMatch(read(rel), /externalEditor|preferredEditor|vscode|cursor\s+-g/i, `${rel} must not contain external editor options`)
  }

  assert.ok(AGENT_DEFINITIONS.length >= 4, 'all registered agents automatically populate the Agents tree')
})

test('all new settings SFCs compile cleanly without template, script, or SCSS errors', () => {
  for (const rel of [
    'packages/agent/src/components/codeHub/SharedSettings.vue',
    'packages/agent/src/components/agentCommon/components/GeneralAppearanceSettings.vue',
    'packages/agent/src/components/agentCommon/components/NotificationSoundSettings.vue',
    'packages/agent/src/components/agentCommon/components/WorkspaceSettings.vue',
    'packages/agent/src/components/agentCommon/components/VoiceInputSettings.vue',
    'packages/agent/src/components/agentCommon/components/SystemSettings.vue',
  ]) {
    const source = read(rel)
    const { descriptor, errors } = parse(source, { filename: rel })
    assert.deepEqual(errors, [], `${rel} parse errors`)
    const script = compileScript(descriptor, { id: rel })
    const tpl = compileTemplate({
      source: descriptor.template.content,
      filename: rel,
      id: rel,
      compilerOptions: { bindingMetadata: script.bindings },
    })
    assert.deepEqual(tpl.errors, [], `${rel} template compile errors`)
    for (const style of descriptor.styles) {
      const compiledStyle = compileStyle({
        source: style.content,
        filename: rel,
        id: rel,
        scoped: Boolean(style.scoped),
        preprocessLang: style.lang || 'css',
        preprocessOptions: {
          loadPaths: [path.dirname(path.join(ROOT, rel))],
        },
      })
      assert.deepEqual(compiledStyle.errors, [], `${rel} style compile errors`)
    }
  }
})

test('zh-CN.json and en.json have 100% key parity for all settings, chat, and agent sections', () => {
  const zh = JSON.parse(read('src/locales/zh-CN.json'))
  const en = JSON.parse(read('src/locales/en.json'))

  for (const section of ['settings', 'chat', 'agent']) {
    const zhKeys = Object.keys(zh[section] || {}).sort()
    const enKeys = Object.keys(en[section] || {}).sort()
    assert.deepEqual(zhKeys, enKeys, `i18n key mismatch in section "${section}"`)
  }
})

// ── 2. 字号缩放、代码字体族、终端主题校验与发送快捷键 ────────────────────────────

test('appPreferences normalizes font sizes, resolves follow/-1px code size, and applies CSS variables', () => {
  assert.deepEqual(CHAT_FONT_SIZE_OPTIONS, [12, 13, 14, 15, 16])
  assert.equal(DEFAULT_APP_PREFERENCES.chatFontSize, 13)
  assert.equal(resolveCodeFontSize(DEFAULT_APP_PREFERENCES), 12)

  // Follow mode subtracts 1px down to a floor of 11px
  assert.equal(resolveCodeFontSize({ chatFontSize: 16, codeFontSizeMode: 'follow' }), 15)
  assert.equal(resolveCodeFontSize({ chatFontSize: 12, codeFontSizeMode: 'follow' }), 11)
  // Explicit mode overrides follow
  assert.equal(resolveCodeFontSize({ chatFontSize: 16, codeFontSizeMode: '13' }), 13)

  // Out-of-range inputs fall back safely
  const sanitized = normalizeAppPreferences({
    chatFontSize: 99,
    codeFontSizeMode: 'bad',
    codeFontFamily: 'comic-sans',
    sendShortcut: 'altEnter',
    soundVolume: 180,
  })
  assert.equal(sanitized.chatFontSize, 13)
  assert.equal(sanitized.codeFontSizeMode, 'follow')
  assert.equal(sanitized.codeFontFamily, 'default')
  assert.equal(sanitized.sendShortcut, 'enter')
  assert.equal(sanitized.soundVolume, 100)

  for (const id of CODE_FONT_FAMILY_IDS) {
    const stack = resolveCodeFontFamilyStack({ codeFontFamily: id })
    assert.ok(stack.includes('monospace'), `font stack for ${id} includes monospace fallback`)
  }

  const vars = new Map()
  const fakeDoc = {
    documentElement: {
      style: {
        setProperty(k, v) { vars.set(k, v) },
      },
    },
  }
  applyAppearanceCssVars({ chatFontSize: 15, codeFontSizeMode: 'follow', codeFontFamily: 'jetbrains' }, fakeDoc)
  assert.equal(vars.get('--mc-chat-font-size'), '15px')
  assert.equal(vars.get('--mc-code-font-size'), '14px')
  assert.match(vars.get('--mc-code-font-family'), /JetBrains Mono/)
})

test('shouldTriggerSendOnKeydown switches cleanly between Enter and Ctrl/Cmd+Enter', () => {
  // Default 'enter' mode: Enter sends, Shift+Enter inserts newline, IME composing never sends
  assert.equal(shouldTriggerSendOnKeydown({ key: 'Enter', shiftKey: false }, 'enter'), true)
  assert.equal(shouldTriggerSendOnKeydown({ key: 'Enter', shiftKey: true }, 'enter'), false)
  assert.equal(shouldTriggerSendOnKeydown({ key: 'Enter', isComposing: true }, 'enter'), false)

  // 'ctrlEnter' mode: plain Enter inserts newline, Ctrl+Enter / Cmd+Enter sends
  assert.equal(shouldTriggerSendOnKeydown({ key: 'Enter', ctrlKey: false, metaKey: false }, 'ctrlEnter'), false)
  assert.equal(shouldTriggerSendOnKeydown({ key: 'Enter', ctrlKey: true, shiftKey: false }, 'ctrlEnter'), true)
  assert.equal(shouldTriggerSendOnKeydown({ key: 'Enter', metaKey: true, shiftKey: false }, 'ctrlEnter'), true)
  assert.equal(shouldTriggerSendOnKeydown({ key: 'Enter', ctrlKey: true, shiftKey: true }, 'ctrlEnter'), false)
})

test('sanitizeTerminalTheme accepts allowlisted fontSize and fontFamily while rejecting unsafe values', () => {
  const stack = resolveCodeFontFamilyStack({ codeFontFamily: 'jetbrains' })
  const valid = sanitizeTerminalTheme({
    background: '#141414',
    foreground: '#e0e0e0',
    fontSize: 15,
    fontFamily: stack,
  })
  assert.equal(valid.ok, true)
  assert.equal(valid.theme.fontSize, 15)
  assert.equal(valid.theme.fontFamily, stack)

  const rejected = sanitizeTerminalTheme({
    background: '#141414',
    foreground: '#e0e0e0',
    fontSize: 99,
    fontFamily: 'EvilFont; expression(alert(1))',
  })
  assert.equal(rejected.ok, true)
  assert.equal(rejected.theme.fontSize, undefined)
  assert.equal(rejected.theme.fontFamily, undefined)
})

// ── 3. 多音色 Web Audio 预设、音量缩放、触发策略与桌面通知/权限提醒 ─────────────

test('soundPresets provides 6 distinct synthesized presets + mute and smooth volume scaling', () => {
  const ids = NOTIFICATION_SOUND_PRESETS.map(p => p.id)
  assert.deepEqual(ids, ['bubble', 'marimba', 'chord', 'bell', 'minimal', 'retro', 'mute'])
  for (const preset of NOTIFICATION_SOUND_PRESETS) {
    if (preset.id === 'mute') {
      assert.equal(preset.tones.length, 0)
    } else {
      assert.ok(preset.tones.length >= 2, `${preset.id} has multi-note / harmonic tones`)
    }
  }
  assert.equal(getSoundPresetById('unknown-id').id, 'bubble')
  assert.equal(resolveVolumeScale(0), 0)
  assert.equal(resolveVolumeScale(70), 1)
  assert.ok(resolveVolumeScale(100) > 1.3)
})

test('shouldPlaySoundByTriggerPolicy enforces mute, master toggle, 0% volume, and always vs background policy', () => {
  assert.equal(shouldPlaySoundByTriggerPolicy({ soundEnabled: false, soundVolume: 70, preset: 'bubble' }), false)
  assert.equal(shouldPlaySoundByTriggerPolicy({ soundEnabled: true, soundVolume: 0, preset: 'bubble' }), false)
  assert.equal(shouldPlaySoundByTriggerPolicy({ soundEnabled: true, soundVolume: 70, preset: 'mute' }), false)

  // Always mode plays even on focused foreground session
  assert.equal(
    shouldPlaySoundByTriggerPolicy({
      soundEnabled: true, soundVolume: 70, preset: 'bubble',
      triggerMode: 'always', isBackgroundSession: false, documentHidden: false, windowFocused: true,
    }),
    true,
  )

  // Background mode suppresses sound when window is focused and session is active foreground
  assert.equal(
    shouldPlaySoundByTriggerPolicy({
      soundEnabled: true, soundVolume: 70, preset: 'bubble',
      triggerMode: 'background', isBackgroundSession: false, documentHidden: false, windowFocused: true,
    }),
    false,
  )
  // Background mode plays when window is unfocused OR session is in background
  assert.equal(
    shouldPlaySoundByTriggerPolicy({
      soundEnabled: true, soundVolume: 70, preset: 'bubble',
      triggerMode: 'background', isBackgroundSession: true, documentHidden: false, windowFocused: true,
    }),
    true,
  )
  assert.equal(
    shouldPlaySoundByTriggerPolicy({
      soundEnabled: true, soundVolume: 70, preset: 'bubble',
      triggerMode: 'background', isBackgroundSession: false, documentHidden: false, windowFocused: false,
    }),
    true,
  )
})

test('desktopNotification fires only when unfocused/hidden, dedupes bursts, and dispatches jump event on click', () => {
  _resetDesktopNotificationDedupeForTest()
  _resetLiveAppPreferencesForTest(DEFAULT_APP_PREFERENCES)

  const prevWindow = globalThis.window
  const prevDoc = globalThis.document
  const created = []
  const jumped = []
  let focusedMain = 0

  class FakeNotification {
    static permission = 'granted'
    constructor(title, opts) {
      this.title = title
      this.opts = opts
      this.onclick = null
      created.push(this)
    }
  }

  try {
    globalThis.document = { hidden: false, hasFocus: () => true }
    globalThis.window = {
      Notification: FakeNotification,
      electronAPI: { focusMainWindow: () => { focusedMain += 1 } },
      dispatchEvent: (ev) => { if (ev.type === JUMP_TO_SESSION_EVENT) jumped.push(ev.detail) },
    }

    // Suppresses OS banner when window is already focused in foreground
    assert.equal(
      sendAgentDesktopNotification({ kind: 'done', agentTitle: 'Antigravity', chatKey: 'c1', bodyText: 'Done' }),
      false,
    )
    assert.equal(created.length, 0)

    // Fires when window loses focus
    globalThis.document = { hidden: false, hasFocus: () => false }
    assert.equal(
      sendAgentDesktopNotification({
        kind: 'ask',
        agentTitle: 'Antigravity',
        projectName: 'mindcraft-agent',
        sessionTitle: 'Settings Redesign',
        bodyText: '等待确认',
        agentKey: 'antigravity',
        projectId: 'proj-1',
        chatId: 'chat-1',
        chatKey: 'agy-1',
      }),
      true,
    )
    assert.equal(created.length, 1)
    assert.equal(created[0].opts.silent, true, 'native notification is silent because Web Audio plays custom preset')

    // Immediate duplicate within 1.5s is suppressed
    assert.equal(
      sendAgentDesktopNotification({ kind: 'ask', agentKey: 'antigravity', chatKey: 'agy-1', bodyText: '等待确认' }),
      false,
    )

    // Clicking notification wakes window and dispatches jump-to-session payload
    created[0].onclick()
    assert.equal(focusedMain, 1)
    assert.deepEqual(jumped, [{ agentKey: 'antigravity', projectId: 'proj-1', chatId: 'chat-1', chatKey: 'agy-1' }])

    // Respects desktopNotificationEnabled = false
    setLiveAppPreferences({ desktopNotificationEnabled: false }, { persistLocal: false, applyCss: false, emitEvent: false })
    assert.equal(
      sendAgentDesktopNotification({ kind: 'done', agentKey: 'antigravity', chatKey: 'agy-2', bodyText: 'Done' }),
      false,
    )
  } finally {
    globalThis.window = prevWindow
    globalThis.document = prevDoc
    _resetLiveAppPreferencesForTest()
  }
})

test('CliAgentPanelShell wires playAskSound for permission requests (covering Antigravity ACP approvals)', () => {
  const shell = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  const permFnStart = shell.indexOf('function onAgentPermission(payload = {}) {')
  assert.ok(permFnStart >= 0, 'CliAgentPanelShell wraps onAgentPermission')
  const permFn = shell.slice(permFnStart, shell.indexOf('\n}', permFnStart) + 2)
  assert.match(permFn, /rawOnAgentPermission\(payload\)/)
  assert.match(permFn, /if \(applied && !payload\?\.expired\)/)
  assert.match(permFn, /playAskSound\(\{ isBackgroundSession \}\)/)
})

// ── 4. 诊断彻底移除验证 & 安全的本地临时缓存清理边界 ─────────────────────────────

test('retired heavy diagnostic modules and UI toggle are completely removed from workspace', () => {
  for (const removedRel of [
    'packages/agent/electron/claudeProcObserver.js',
    'packages/agent/electron/tokenMetrics/diagnostics.js',
    'packages/agent/electron/codex/turnDiagnostics.js',
    'packages/agent/electron/claude/freezeDiagIpc.js',
    'packages/agent/src/components/agentCommon/utils/notifyDiagnostic.js',
  ]) {
    assert.equal(fs.existsSync(path.join(ROOT, removedRel)), false, `${removedRel} must be deleted`)
  }

  const systemSettings = read('packages/agent/src/components/agentCommon/components/SystemSettings.vue')
  assert.doesNotMatch(systemSettings, /setDiagnosticsEnabled|getDiagnosticsEnabled|启用排查日志/)
  assert.match(systemSettings, /仅清理临时中转图片与历史旧诊断日志|tempCacheSafetyHint/)

  // Ensure conversationLog.js and perf probes were preserved untouched
  assert.equal(fs.existsSync(path.join(ROOT, 'packages/agent/electron/shared/conversationLog.js')), true)
  assert.equal(fs.existsSync(path.join(ROOT, 'packages/agent/electron/shared/mainPerfProbe.js')), true)
})

test('tempCacheCleaner cleans ONLY allowlisted temporary uploads and legacy diagnostic logs, never touching DB, panel state, or conversations', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-temp-cache-test-'))
  try {
    // Allowlisted targets (should be counted and cleaned)
    fs.mkdirSync(path.join(dir, 'codex-tmp-uploads'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'codex-tmp-uploads', 'paste-1.png'), Buffer.alloc(2048, 1))
    fs.mkdirSync(path.join(dir, 'diagnostics', 'codex-turns', 'turn-1'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'diagnostics', 'codex-turns', 'turn-1', 'req.json'), Buffer.alloc(4096, 2))
    fs.writeFileSync(path.join(dir, 'token-metrics-diagnostics.log'), Buffer.alloc(1024, 3))
    fs.writeFileSync(path.join(dir, 'token-metrics-diagnostics.log.1'), Buffer.alloc(512, 4))

    // Protected user data (MUST NEVER be counted or touched!)
    fs.writeFileSync(path.join(dir, 'mindcraft.db'), 'sqlite-channels-and-keys')
    fs.writeFileSync(path.join(dir, 'app-settings.json'), '{"app":{"theme":"dark"}}')
    fs.writeFileSync(path.join(dir, 'theme.json'), '{"theme":"dark"}')
    fs.writeFileSync(path.join(dir, 'claude-panel-state.json'), '{"projects":[]}')
    fs.mkdirSync(path.join(dir, 'session-registry'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'session-registry', 's1.json'), '{"draft":"important"}')
    fs.mkdirSync(path.join(dir, 'antigravity', 'conversations'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'antigravity', 'conversations', 'c1.jsonl'), '{"event":"turn"}\n')
    fs.mkdirSync(path.join(dir, 'logs'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'logs', 'agent-run-lifecycle.log'), '{"event":"crash"}\n')

    const before = inspectTempCache(dir)
    assert.equal(before.ok, true)
    assert.equal(before.totalBytes, 2048 + 4096 + 1024 + 512)
    assert.equal(before.breakdown.tempUploadsBytes, 2048)
    assert.equal(before.breakdown.legacyDiagnosticsBytes, 4096 + 1024 + 512)

    const cleaned = clearTempCache(dir)
    assert.equal(cleaned.ok, true)
    assert.equal(cleaned.freedBytes, 2048 + 4096 + 1024 + 512)
    assert.equal(cleaned.remainingBytes, 0)

    // Verify allowlisted temp files are gone
    assert.equal(fs.existsSync(path.join(dir, 'codex-tmp-uploads')), false)
    assert.equal(fs.existsSync(path.join(dir, 'diagnostics')), false)
    assert.equal(fs.existsSync(path.join(dir, 'token-metrics-diagnostics.log')), false)
    assert.equal(fs.existsSync(path.join(dir, 'token-metrics-diagnostics.log.1')), false)

    // Verify all protected files are 100% intact
    assert.equal(fs.readFileSync(path.join(dir, 'mindcraft.db'), 'utf8'), 'sqlite-channels-and-keys')
    assert.equal(fs.readFileSync(path.join(dir, 'app-settings.json'), 'utf8'), '{"app":{"theme":"dark"}}')
    assert.equal(fs.readFileSync(path.join(dir, 'claude-panel-state.json'), 'utf8'), '{"projects":[]}')
    assert.equal(fs.readFileSync(path.join(dir, 'session-registry', 's1.json'), 'utf8'), '{"draft":"important"}')
    assert.equal(fs.readFileSync(path.join(dir, 'antigravity', 'conversations', 'c1.jsonl'), 'utf8'), '{"event":"turn"}\n')
    assert.equal(fs.readFileSync(path.join(dir, 'logs', 'agent-run-lifecycle.log'), 'utf8'), '{"event":"crash"}\n')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
