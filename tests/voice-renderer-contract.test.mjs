import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { createPinia, setActivePinia } from 'pinia'

import {
  FLUSH_BEFORE_SEND_TIMEOUT_MS,
  PCM_16K_WORKLET_SOURCE,
  PTT_HOLD_THRESHOLD_MS,
  SILENCE_RING_WINDOW_MS,
  SILENCE_STAGE1_MIN_MS,
  _resetVoiceDictationGlobalsForTest,
  createVoiceCursorSplicer,
  doesEventMatchShortcutCombo,
  handleGlobalVoiceShortcutKeydown,
  handleGlobalVoiceShortcutKeyup,
  useVoiceDictation,
} from '../packages/agent/src/components/agentCommon/composables/useVoiceDictation.js'
import { DEFAULT_SHORTCUTS, SHORTCUT_GROUPS } from '../packages/agent/src/settings/defaultShortcuts.js'
import { useShortcutStore } from '../packages/agent/src/stores/useShortcutStore.js'
import { DEFAULT_APP_PREFERENCES, _resetLiveAppPreferencesForTest } from '../packages/agent/src/settings/appPreferences.mjs'

const require = createRequire(import.meta.url)
const { parse, compileScript, compileTemplate, compileStyle } = require('vue/compiler-sfc')

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

function createMockTextarea(initialValue = '', initialCaret = initialValue.length) {
  const listeners = new Map()
  const el = {
    value: initialValue,
    selectionStart: initialCaret,
    selectionEnd: initialCaret,
    focused: false,
    focus() {
      el.focused = true
      for (const fn of listeners.get('focus') || []) fn({})
    },
    setSelectionRange(start, end) {
      el.selectionStart = start
      el.selectionEnd = end
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
    dispatchKeydown(event) {
      for (const fn of listeners.get('keydown') || []) fn(event)
    },
  }
  return el
}

function createMockVoiceEnvironment({
  installed = true,
  deviceFailExact = false,
  permissionDenied = false,
  flushText = '',
  flushDelayMs = 0,
} = {}) {
  const voiceEventListeners = new Set()
  const progressListeners = new Set()
  const calls = {
    startSession: [],
    startSessionPayloads: [],
    pushAudio: [],
    flushSession: [],
    stopSession: [],
    installModel: 0,
    cancelInstall: 0,
    removeModel: 0,
    warmup: 0,
    openSystemSettings: 0,
    getUserMediaConstraints: [],
    tracksStopped: 0,
  }

  let isModelInstalled = installed
  let activeWorkletPort = null
  let resolvePendingInstall = null

  const electronAPI = {
    voiceGetStatus: async () => ({
      installed: isModelInstalled,
      installing: false,
      state: isModelInstalled ? 'ready' : 'not_installed',
      diskBytes: isModelInstalled ? 241357257 : 0,
      expectedDownloadBytes: 157225135,
      workerState: 'ready',
      workerReady: true,
    }),
    voiceInstallModel: () => {
      calls.installModel += 1
      return new Promise((resolve) => {
        resolvePendingInstall = (ok = true) => {
          if (ok) isModelInstalled = true
          resolve({
            ok,
            installed: isModelInstalled,
            diskBytes: isModelInstalled ? 241357257 : 0,
          })
        }
      })
    },
    voiceCancelInstall: async () => {
      calls.cancelInstall += 1
      if (resolvePendingInstall) {
        resolvePendingInstall(false)
        resolvePendingInstall = null
      }
      return { ok: true, cancelled: true }
    },
    voiceRemoveModel: async () => {
      calls.removeModel += 1
      isModelInstalled = false
      return { ok: true, installed: false }
    },
    voiceWarmup: async () => {
      calls.warmup += 1
      return { ok: true, ready: true }
    },
    voiceStartSession: async (payload) => {
      const sid = typeof payload === 'string' ? payload : payload?.sessionId
      calls.startSession.push(sid)
      calls.startSessionPayloads.push(payload)
      if (!isModelInstalled) {
        return { ok: false, code: 'MODEL_NOT_INSTALLED', error: 'Not installed' }
      }
      return { ok: true, sessionId: sid, ready: true }
    },
    voicePushAudio: (payload) => {
      calls.pushAudio.push(payload)
    },
    voiceFlushSession: async (payload) => {
      const sid = typeof payload === 'string' ? payload : payload?.sessionId
      calls.flushSession.push(sid)
      if (flushDelayMs > 0) {
        await new Promise((r) => setTimeout(r, flushDelayMs))
      }
      return {
        ok: true,
        sessionId: sid,
        finalText: flushText,
        flushedText: flushText,
      }
    },
    voiceStopSession: async (payload) => {
      calls.stopSession.push(payload)
      return {
        ok: true,
        sessionId: payload?.sessionId,
        finalText: payload?.flush ? flushText : '',
        flushedText: payload?.flush ? flushText : '',
      }
    },
    onVoiceEvent: (cb) => {
      voiceEventListeners.add(cb)
      return () => voiceEventListeners.delete(cb)
    },
    onVoiceInstallProgress: (cb) => {
      progressListeners.add(cb)
      return () => progressListeners.delete(cb)
    },
    openSystemSettings: () => {
      calls.openSystemSettings += 1
    },
  }

  const mediaDevices = {
    getUserMedia: async (constraints) => {
      calls.getUserMediaConstraints.push(constraints)
      if (permissionDenied) {
        const err = new Error('Permission denied by system')
        err.name = 'NotAllowedError'
        throw err
      }
      if (deviceFailExact && constraints?.audio?.deviceId?.exact) {
        const err = new Error('Requested device not found')
        err.name = 'OverconstrainedError'
        throw err
      }
      return {
        getTracks: () => [
          {
            stop() {
              calls.tracksStopped += 1
            },
          },
        ],
      }
    },
  }

  const createAudioContext = async () => {
    const port = {
      onmessage: null,
      postMessage(msg) {
        if (msg?.type === 'flush') {
          // Simulate residual 80 samples flushed right before worklet_flushed ack
          port.onmessage?.({ data: new Float32Array(80).fill(0.05) })
          port.onmessage?.({ data: { type: 'worklet_flushed', reqId: msg.reqId } })
        }
      },
    }
    activeWorkletPort = port
    const workletNode = {
      port,
      connect() {},
      disconnect() {},
    }
    return {
      state: 'running',
      destination: {},
      audioWorklet: {
        addModule: async () => {},
      },
      createAudioWorkletNode: () => workletNode,
      createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
      createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
      close: async () => {},
    }
  }

  return {
    electronAPI,
    mediaDevices,
    createAudioContext,
    calls,
    emitVoiceEvent(payload) {
      for (const cb of [...voiceEventListeners]) cb(payload)
    },
    emitInstallProgress(payload) {
      for (const cb of [...progressListeners]) cb(payload)
    },
    finishInstall(ok = true) {
      if (resolvePendingInstall) {
        const fn = resolvePendingInstall
        resolvePendingInstall = null
        fn(ok)
      }
    },
    pushFakeMicPcm(samples) {
      activeWorkletPort?.onmessage?.({ data: samples })
    },
  }
}

// ── 1. 光标级流式 partial -> partial -> final 替换、中间插入与手动移光标新锚点续写 ──

test('cursor splicer preserves prefix/suffix across partial -> partial -> final and re-anchors on manual caret move or edit', () => {
  const el = createMockTextarea('请帮我优化  的性能', 6) // caret right between the two spaces: "请帮我优化 " | " 的性能"
  let modelText = el.value

  const splicer = createVoiceCursorSplicer({
    getTextarea: () => el,
    getText: () => modelText,
    setText: (next, caret) => {
      modelText = next
      el.value = next
      el.setSelectionRange(caret, caret)
    },
  })

  splicer.beginSession()

  // Utterance 1: partial -> longer partial -> punctuated final in the middle of existing text
  splicer.applyPartial('语音输', 1)
  assert.equal(modelText, '请帮我优化 语音输 的性能')
  assert.equal(el.selectionStart, 9)

  splicer.applyPartial('语音输入模块', 1)
  assert.equal(modelText, '请帮我优化 语音输入模块 的性能')
  assert.equal(el.selectionStart, 12)

  splicer.applyFinal('语音输入模块（离线版）', 1)
  assert.equal(modelText, '请帮我优化 语音输入模块（离线版） 的性能')
  assert.equal(el.selectionStart, 17)

  // Utterance 2 immediately following without moving caret continues right after utterance 1
  splicer.applyPartial('以及内存', 2)
  assert.equal(modelText, '请帮我优化 语音输入模块（离线版）以及内存 的性能')
  splicer.applyFinal('以及内存占用', 2)
  assert.equal(modelText, '请帮我优化 语音输入模块（离线版）以及内存占用 的性能')
  assert.equal(el.selectionStart, 23)

  // User manually moves caret to the very end of the textarea during pause
  el.setSelectionRange(modelText.length, modelText.length)

  // Utterance 3 automatically re-anchors at the new selectionStart without clobbering existing suffix!
  splicer.applyPartial('，谢谢', 3)
  assert.equal(modelText, '请帮我优化 语音输入模块（离线版）以及内存占用 的性能，谢谢')
  splicer.applyFinal('，并补齐单测。', 3)
  assert.equal(modelText, '请帮我优化 语音输入模块（离线版）以及内存占用 的性能，并补齐单测。')
  assert.equal(el.selectionStart, modelText.length)

  // User manually edits text in the middle and places caret at index 0
  modelText = '紧急：' + modelText
  el.value = modelText
  el.setSelectionRange(3, 3)

  splicer.applyPartial('先跑测试', 4)
  assert.equal(modelText.startsWith('紧急：先跑测试请帮我优化'), true)
  splicer.applyFinal('先跑测试，', 4)
  assert.equal(modelText.startsWith('紧急：先跑测试，请帮我优化'), true)
})

// ── 2. Alt+V 轻敲 (<300ms) 连续听写 vs 长按 (>=300ms) 松手立即收麦 + 快捷键匹配 ──

test('Alt+V <300ms tap stays in continuous dictation while >=300ms hold flushes and stops immediately on keyup', async (t) => {
  _resetVoiceDictationGlobalsForTest()
  _resetLiveAppPreferencesForTest(DEFAULT_APP_PREFERENCES)

  let fakeNow = 1000
  const env = createMockVoiceEnvironment({ installed: true, flushText: '对讲机模式定稿。' })
  const el = createMockTextarea('', 0)
  let text = ''

  setActivePinia(createPinia())
  const shortcutStore = useShortcutStore()
  assert.equal(SHORTCUT_GROUPS.voice, '语音输入')
  assert.equal(DEFAULT_SHORTCUTS['voice.dictation']?.keys, 'Alt+V')

  // Case-insensitive & macOS Option+V (event.code === 'KeyV') matching
  assert.equal(doesEventMatchShortcutCombo({ key: 'v', code: 'KeyV', altKey: true }, 'Alt+V'), true)
  assert.equal(doesEventMatchShortcutCombo({ key: 'V', code: 'KeyV', altKey: true }, 'Alt+V'), true)
  assert.equal(doesEventMatchShortcutCombo({ key: '√', code: 'KeyV', altKey: true }, 'Alt+V'), true)
  assert.equal(doesEventMatchShortcutCombo({ key: 'v', code: 'KeyV', ctrlKey: true, altKey: true }, 'Alt+V'), false)

  const dictation = useVoiceDictation({
    getTextarea: () => el,
    getText: () => text,
    setText: (val, caret) => {
      text = val
      el.value = val
      el.setSelectionRange(caret, caret)
    },
    now: () => fakeNow,
    electronAPI: env.electronAPI,
    mediaDevices: env.mediaDevices,
    createAudioContext: env.createAudioContext,
  })
  t.after(() => {
    dictation.dispose()
    _resetVoiceDictationGlobalsForTest()
  })

  // (A) Tap < 300ms (120ms): remains listening in continuous mode
  fakeNow = 1000
  const firedTap = handleGlobalVoiceShortcutKeydown({
    key: 'v',
    code: 'KeyV',
    altKey: true,
    repeat: false,
    preventDefault() {},
    stopPropagation() {},
  })
  assert.equal(firedTap, true)
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(dictation.isListening.value, true)

  // Key repeat while held is ignored
  handleGlobalVoiceShortcutKeydown({
    key: 'v',
    code: 'KeyV',
    altKey: true,
    repeat: true,
    preventDefault() {},
    stopPropagation() {},
  })
  assert.equal(dictation.isListening.value, true)

  fakeNow = 1120 // 120ms < 300ms
  handleGlobalVoiceShortcutKeyup({ key: 'v', code: 'KeyV', altKey: true })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(dictation.isListening.value, true, 'tap <300ms keeps continuous dictation open')
  assert.equal(dictation.dictationMode.value, 'continuous')

  // Pressing Alt+V again while already in continuous dictation stops & finalizes immediately
  fakeNow = 2000
  handleGlobalVoiceShortcutKeydown({
    key: 'v',
    code: 'KeyV',
    altKey: true,
    repeat: false,
    preventDefault() {},
    stopPropagation() {},
  })
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(dictation.isListening.value, false, 'second tap stops continuous dictation')
  assert.equal(env.calls.stopSession.at(-1)?.reason, 'shortcut-toggle')

  // (B) Hold >= 300ms (450ms): push-to-talk mode flushes & stops immediately on key release!
  text = ''
  el.value = ''
  el.setSelectionRange(0, 0)
  fakeNow = 5000
  handleGlobalVoiceShortcutKeydown({
    key: 'v',
    code: 'KeyV',
    altKey: true,
    repeat: false,
    preventDefault() {},
    stopPropagation() {},
  })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(dictation.isListening.value, true)

  fakeNow = 5000 + PTT_HOLD_THRESHOLD_MS + 150 // 450ms >= 300ms
  // Releasing Alt first (or V first) releases PTT immediately
  handleGlobalVoiceShortcutKeyup({ key: 'Alt', code: 'AltLeft', altKey: false })
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(dictation.isListening.value, false, 'hold >=300ms stops immediately on release')
  assert.equal(env.calls.stopSession.at(-1)?.reason, 'ptt-release')
  assert.equal(text, '对讲机模式定稿。')

  // (C) Customizing 'voice.dictation' in useShortcutStore dynamically updates the active shortcut
  shortcutStore.updateShortcut('voice.dictation', 'Ctrl+Shift+M')
  assert.equal(dictation.shortcutLabel.value, 'Ctrl+Shift+M')
  assert.equal(
    handleGlobalVoiceShortcutKeydown({ key: 'v', code: 'KeyV', altKey: true }),
    false,
    'old Alt+V no longer triggers after user customized shortcut',
  )
  assert.equal(
    handleGlobalVoiceShortcutKeydown({ key: 'm', code: 'KeyM', ctrlKey: true, shiftKey: true }),
    true,
    'newly recorded Ctrl+Shift+M triggers immediately',
  )
  await new Promise((r) => setTimeout(r, 10))
  await dictation.flushAndStop('manual')
})

// ── 3. 两段式静音倒计时（开口前 6s vs 说话后 5s、最后 1.5s 收缩环递减、重新开口清零续期） ──

test('two-stage silence auto-stop tolerates 6s before speech, 5s after speech, exposes 1.5s countdown ratio, and resets instantly on speech', async (t) => {
  _resetVoiceDictationGlobalsForTest()
  let fakeNow = 10000
  let silenceSettingMs = 5000
  const env = createMockVoiceEnvironment({ installed: true })
  const el = createMockTextarea('', 0)
  let text = ''

  const dictation = useVoiceDictation({
    getTextarea: () => el,
    getText: () => text,
    setText: (val, caret) => {
      text = val
      el.value = val
      el.setSelectionRange(caret, caret)
    },
    now: () => fakeNow,
    getSilenceTimeoutMs: () => silenceSettingMs,
    electronAPI: env.electronAPI,
    mediaDevices: env.mediaDevices,
    createAudioContext: env.createAudioContext,
  })
  t.after(() => {
    dictation.dispose()
    _resetVoiceDictationGlobalsForTest()
  })

  // Stage 1: Before any speech has been detected, tolerates Math.max(5000, 6000) = 6000ms
  const startRes = await dictation.startListening({ mode: 'continuous' })
  assert.equal(startRes.ok, true)
  const sessionId = startRes.sessionId
  assert.equal(SILENCE_STAGE1_MIN_MS, 6000)
  assert.equal(SILENCE_RING_WINDOW_MS, 1500)

  // At 4.4s elapsed (1600ms remaining > 1500ms): still listening, ring ratio is 0
  fakeNow = 10000 + 4400
  dictation.tickSilenceTimer(fakeNow)
  assert.equal(dictation.isListening.value, true)
  assert.equal(dictation.silenceCountdownRatio.value, 0)

  // At 5.0s elapsed (would have timed out if 5s, but Stage 1 is 6s -> 1000ms remaining):
  fakeNow = 10000 + 5000
  dictation.tickSilenceTimer(fakeNow)
  assert.equal(dictation.isListening.value, true, 'Stage 1 waits 6s before user speaks')
  assert.ok(
    Math.abs(dictation.silenceCountdownRatio.value - 1000 / 1500) < 0.01,
    `expected ratio ~0.6667, got ${dictation.silenceCountdownRatio.value}`,
  )

  // At 5.5s elapsed (500ms remaining -> ratio decreases to ~0.3333)
  fakeNow = 10000 + 5500
  dictation.tickSilenceTimer(fakeNow)
  assert.ok(
    dictation.silenceCountdownRatio.value < 0.35 && dictation.silenceCountdownRatio.value > 0.32,
    `countdown ratio decreases smoothly: ${dictation.silenceCountdownRatio.value}`,
  )

  // User starts speaking at 5.6s! Timer & countdown ring immediately reset to 0!
  fakeNow = 10000 + 5600
  env.emitVoiceEvent({ type: 'vad', sessionId, rms: 0.09, db: -21, speaking: true })
  assert.equal(dictation.speaking.value, true)
  assert.equal(dictation.silenceCountdownRatio.value, 0, 'speaking immediately clears countdown ring')

  env.emitVoiceEvent({ type: 'partial', sessionId, utteranceId: 1, text: '你好世界' })
  env.emitVoiceEvent({ type: 'final', sessionId, utteranceId: 1, text: '你好世界。' })
  assert.equal(text, '你好世界。')

  // User stops speaking at t = 20000 -> Stage 2 begins with 5000ms full renewal!
  fakeNow = 20000
  env.emitVoiceEvent({ type: 'vad', sessionId, rms: 0.002, db: -55, speaking: false })

  // At t = 23500 (3500ms silent -> 1500ms remaining): ratio = 1.0
  fakeNow = 23500
  dictation.tickSilenceTimer(fakeNow)
  assert.equal(dictation.silenceCountdownRatio.value, 1)

  // At t = 24250 (4250ms silent -> 750ms remaining): ratio = 0.5
  fakeNow = 24250
  dictation.tickSilenceTimer(fakeNow)
  assert.equal(dictation.silenceCountdownRatio.value, 0.5)

  // User speaks again at t = 24600 -> instant full renewal!
  fakeNow = 24600
  env.emitVoiceEvent({ type: 'vad', sessionId, rms: 0.08, db: -22, speaking: true })
  assert.equal(dictation.silenceCountdownRatio.value, 0)
  fakeNow = 25000
  env.emitVoiceEvent({ type: 'vad', sessionId, rms: 0.001, db: -60, speaking: false })

  // Now 5000ms of continuous silence after speech (t = 30000) triggers auto-stop!
  fakeNow = 30000
  dictation.tickSilenceTimer(fakeNow)
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(dictation.isListening.value, false)
  assert.equal(env.calls.stopSession.at(-1)?.reason, 'silence-timeout')

  // When silenceSettingMs === 0 ("不自动收麦"), never auto-stops even after 60s
  silenceSettingMs = 0
  fakeNow = 40000
  await dictation.startListening({ mode: 'continuous' })
  fakeNow = 100000
  dictation.tickSilenceTimer(fakeNow)
  assert.equal(dictation.isListening.value, true)
  assert.equal(dictation.silenceCountdownRatio.value, 0)
  await dictation.flushAndStop('manual')
})

// ── 4. 发送前 flushBeforeSend 直冲刷定稿 & 切会话防串音 & 按需下载完成后自动开麦 ──

test('flushBeforeSend flushes worklet + session tail before send, and flushAndStopOnScopeChange prevents session crosstalk', async (t) => {
  _resetVoiceDictationGlobalsForTest()

  // Part A: flushBeforeSend flushes residual worklet PCM + awaits voiceFlushSession and splices final tail
  const env = createMockVoiceEnvironment({
    installed: true,
    flushText: '帮我跑一下单测。',
  })
  let currentScope = 'chat-A'
  const draftsByScope = {
    'chat-A': '前缀：',
    'chat-B': '',
  }
  const el = createMockTextarea(draftsByScope['chat-A'], draftsByScope['chat-A'].length)

  const dictation = useVoiceDictation({
    getTextarea: () => el,
    getText: () => draftsByScope[currentScope],
    setText: (val, caret) => {
      draftsByScope[currentScope] = val
      el.value = val
      el.setSelectionRange(caret, caret)
    },
    getScopeKey: () => currentScope,
    onCommitScopeDraft: (scope, committed) => {
      draftsByScope[scope] = committed
    },
    electronAPI: env.electronAPI,
    mediaDevices: env.mediaDevices,
    createAudioContext: env.createAudioContext,
  })
  t.after(() => {
    dictation.dispose()
    _resetVoiceDictationGlobalsForTest()
  })

  const started = await dictation.startListening({ mode: 'continuous' })
  assert.equal(started.ok, true)
  env.emitVoiceEvent({
    type: 'partial',
    sessionId: started.sessionId,
    utteranceId: 1,
    text: '帮我跑一下',
  })
  assert.equal(draftsByScope['chat-A'], '前缀：帮我跑一下')

  // User clicks Send directly while speaking without turning off mic first
  const finalReadyToSend = await dictation.flushBeforeSend()
  assert.equal(dictation.isListening.value, false)
  assert.equal(env.calls.pushAudio.length >= 1, true, 'worklet residual buffer flushed to voicePushAudio')
  assert.equal(env.calls.flushSession.length, 1, 'voiceFlushSession invoked before send')
  assert.equal(finalReadyToSend, '前缀：帮我跑一下单测。')
  assert.equal(draftsByScope['chat-A'], '前缀：帮我跑一下单测。')

  // Part B: Tab / Scope switch anti-crosstalk — late voice events from chat-A NEVER leak into chat-B
  draftsByScope['chat-A'] = '会话A既有内容：'
  draftsByScope['chat-B'] = '会话B独立草稿'
  currentScope = 'chat-A'
  el.value = draftsByScope['chat-A']
  el.setSelectionRange(el.value.length, el.value.length)

  const started2 = await dictation.startListening({ mode: 'continuous' })
  env.emitVoiceEvent({
    type: 'partial',
    sessionId: started2.sessionId,
    utteranceId: 1,
    text: '正在说的半句话',
  })
  assert.equal(draftsByScope['chat-A'], '会话A既有内容：正在说的半句话')

  // Before switching activeTab from chat-A to chat-B:
  dictation.flushAndStopOnScopeChange('chat-A')
  currentScope = 'chat-B'
  el.value = draftsByScope['chat-B']
  el.setSelectionRange(el.value.length, el.value.length)

  // Even if a late IPC packet from the old sessionId arrives after switching to chat-B:
  env.emitVoiceEvent({
    type: 'final',
    sessionId: started2.sessionId,
    utteranceId: 1,
    text: '绝不能串进会话B的文字！',
  })

  assert.equal(dictation.isListening.value, false)
  assert.equal(draftsByScope['chat-A'], '会话A既有内容：正在说的半句话', 'recognized text committed safely to chat-A')
  assert.equal(draftsByScope['chat-B'], '会话B独立草稿', 'chat-B draft is 100% untouched (zero crosstalk)')
})

test('flushBeforeSend enforces 800ms safety timeout and preserves partial draft if worker hangs', async (t) => {
  _resetVoiceDictationGlobalsForTest()
  assert.equal(FLUSH_BEFORE_SEND_TIMEOUT_MS, 800)

  const env = createMockVoiceEnvironment({
    installed: true,
    flushText: '迟到的结果',
    flushDelayMs: 2500, // Longer than 800ms safety cap
  })
  const el = createMockTextarea('', 0)
  let text = ''

  const dictation = useVoiceDictation({
    getTextarea: () => el,
    getText: () => text,
    setText: (val, caret) => {
      text = val
      el.value = val
      el.setSelectionRange(caret, caret)
    },
    electronAPI: env.electronAPI,
    mediaDevices: env.mediaDevices,
    createAudioContext: env.createAudioContext,
  })
  t.after(() => {
    dictation.dispose()
    _resetVoiceDictationGlobalsForTest()
  })

  const started = await dictation.startListening()
  env.emitVoiceEvent({ type: 'partial', sessionId: started.sessionId, utteranceId: 1, text: '已识别的实时预览' })

  const t0 = Date.now()
  const readyText = await dictation.flushBeforeSend()
  const elapsed = Date.now() - t0
  assert.ok(elapsed < 1300, `flushBeforeSend bounded by ~800ms safety timeout (took ${elapsed}ms)`)
  assert.equal(readyText, '已识别的实时预览', 'commits partial text cleanly on timeout without blocking send')
  assert.equal(dictation.isListening.value, false)
})

test('uninstalled model opens download popover, auto-starts recording on completion, and falls back on missing deviceId', async (t) => {
  _resetVoiceDictationGlobalsForTest()
  const env = createMockVoiceEnvironment({
    installed: false,
    deviceFailExact: true,
  })
  const el = createMockTextarea('', 0)
  let text = ''

  const dictation = useVoiceDictation({
    getTextarea: () => el,
    getText: () => text,
    setText: (val) => { text = val; el.value = val },
    getDeviceId: () => 'unplugged-usb-mic-id',
    electronAPI: env.electronAPI,
    mediaDevices: env.mediaDevices,
    createAudioContext: env.createAudioContext,
  })
  t.after(() => {
    dictation.dispose()
    _resetVoiceDictationGlobalsForTest()
  })

  // First click when model is not installed opens inline download popover
  await dictation.toggleDictation()
  assert.equal(dictation.isListening.value, false)
  assert.equal(dictation.downloadPopoverOpen.value, true)

  // Click one-click download: streams progress and auto-starts recording the moment download finishes!
  const dlPromise = dictation.startDownloadAndAutoListen()
  env.emitInstallProgress({
    state: 'downloading',
    percent: 42.5,
    transferredBytes: 66 * 1024 * 1024,
    totalBytes: 155 * 1024 * 1024,
    speedBps: 12.4 * 1024 * 1024,
  })
  assert.equal(dictation.isInstalling.value, true)
  assert.equal(dictation.installProgress.value?.percent, 42.5)

  env.finishInstall(true)
  await dlPromise
  assert.equal(dictation.modelInstalled.value, true)
  assert.equal(dictation.downloadPopoverOpen.value, false)
  assert.equal(dictation.isListening.value, true, 'automatically begins listening right after model install!')

  // Verify disconnected preferred deviceId automatically fell back to default microphone
  assert.equal(env.calls.getUserMediaConstraints.length, 2)
  assert.equal(env.calls.getUserMediaConstraints[0].audio.deviceId.exact, 'unplugged-usb-mic-id')
  assert.equal(env.calls.getUserMediaConstraints[1].audio.deviceId, undefined)

  // Pressing Escape inside textarea stops dictation cleanly
  let escPrevented = false
  el.dispatchKeydown({
    key: 'Escape',
    defaultPrevented: false,
    preventDefault() { escPrevented = true },
    stopPropagation() {},
  })
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(escPrevented, true)
  assert.equal(dictation.isListening.value, false)
})

test('microphone permission denied surfaces privacy guide and invokes openSystemSettings', async (t) => {
  _resetVoiceDictationGlobalsForTest()
  const env = createMockVoiceEnvironment({
    installed: true,
    permissionDenied: true,
  })
  const el = createMockTextarea('', 0)
  const dictation = useVoiceDictation({
    getTextarea: () => el,
    electronAPI: env.electronAPI,
    mediaDevices: env.mediaDevices,
    createAudioContext: env.createAudioContext,
  })
  t.after(() => {
    dictation.dispose()
    _resetVoiceDictationGlobalsForTest()
  })

  const res = await dictation.startListening()
  assert.equal(res.ok, false)
  assert.equal(dictation.isListening.value, false)
  assert.equal(dictation.permissionDenied.value, true)
  assert.equal(dictation.downloadPopoverOpen.value, true)

  dictation.openSystemMicrophoneSettings()
  assert.equal(env.calls.openSystemSettings, 1)
})

test('inline PCM_16K_WORKLET_SOURCE downsamples 48kHz stereo to 16kHz mono Float32 chunks and flushes tail', () => {
  assert.match(PCM_16K_WORKLET_SOURCE, /registerProcessor\('pcm-16k-worklet'/)
  const posted = []
  let registeredName = ''
  let RegisteredCtor = null

  class FakeAudioWorkletProcessor {
    constructor() {
      this.port = {
        onmessage: null,
        postMessage: (data) => posted.push(data),
      }
    }
  }

  new Function(
    'AudioWorkletProcessor',
    'sampleRate',
    'registerProcessor',
    PCM_16K_WORKLET_SOURCE,
  )(FakeAudioWorkletProcessor, 48000, (name, ctor) => {
    registeredName = name
    RegisteredCtor = ctor
  })

  assert.equal(registeredName, 'pcm-16k-worklet')
  const proc = new RegisteredCtor()

  // Feed 4800 stereo frames @ 48kHz (= 100ms -> exactly 1600 samples @ 16kHz) + 240 extra frames (= 80 residual samples)
  const ch0 = new Float32Array(5040).fill(0.4)
  const ch1 = new Float32Array(5040).fill(0.2)
  proc.process([[ch0, ch1]])

  assert.equal(posted.length, 1, 'emits one full 1600-sample 100ms chunk')
  assert.ok(posted[0] instanceof Float32Array)
  assert.equal(posted[0].length, 1600)
  assert.ok(Math.abs(posted[0][0] - 0.3) < 1e-5, 'downmixes stereo (0.4 + 0.2)/2 = 0.3')

  // Flush remaining 80 samples
  proc.port.onmessage({ data: { type: 'flush', reqId: 'r1' } })
  assert.equal(posted.length, 3)
  assert.ok(posted[1] instanceof Float32Array)
  assert.equal(posted[1].length, 80)
  assert.deepEqual(posted[2], { type: 'worklet_flushed', reqId: 'r1' })
})

// ── 5. SFC 编译校验与中英文语言包 100% 键对称校验 ──

test('VoiceMicButton, VoiceInputSettings, CliAgentPanelShell, SideAskComposer, InputArea, and SharedSettings compile with 0 errors', () => {
  const sfcPaths = [
    'packages/agent/src/components/agentCommon/components/VoiceMicButton.vue',
    'packages/agent/src/components/agentCommon/components/VoiceInputSettings.vue',
    'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue',
    'packages/agent/src/components/agentCommon/components/SideAskComposer.vue',
    'packages/agent/src/components/chat/InputArea.vue',
    'packages/agent/src/components/codeHub/SharedSettings.vue',
  ]

  for (const rel of sfcPaths) {
    const source = read(rel)
    const { descriptor, errors } = parse(source, { filename: rel })
    assert.deepEqual(errors, [], `${rel} SFC parse errors`)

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

function collectFlatKeys(obj, prefix = '') {
  const out = []
  for (const [k, v] of Object.entries(obj || {})) {
    const pathKey = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      out.push(...collectFlatKeys(v, pathKey))
    } else {
      out.push(pathKey)
    }
  }
  return out.sort()
}

test('zh-CN.json and en.json maintain 100% recursive key parity across the entire locale bundle', () => {
  const zh = JSON.parse(read('src/locales/zh-CN.json'))
  const en = JSON.parse(read('src/locales/en.json'))

  assert.deepEqual(
    collectFlatKeys(zh),
    collectFlatKeys(en),
    'zh-CN.json and en.json must have 100% identical keys',
  )
})

test('VoiceMicButton and VoiceInputSettings SSR render all visual states & 4 cards with zero raw i18n keys', async () => {
  _resetVoiceDictationGlobalsForTest()
  const { createSSRApp, h, ref } = require('vue')
  const { renderToString } = require('vue/server-renderer')
  const { createI18n } = require('vue-i18n')
  const { loadSfc, loadLocales } = await import('./helpers/sfc-ssr.mjs')
  const voiceDictMod = await import('../packages/agent/src/components/agentCommon/composables/useVoiceDictation.js')
  const appPrefsStoreMod = await import('../packages/agent/src/stores/useAppPreferencesStore.js')
  const shortcutStoreMod = await import('../packages/agent/src/stores/useShortcutStore.js')
  const defaultShortcutsMod = await import('../packages/agent/src/settings/defaultShortcuts.js')

  const locales = loadLocales()
  const pinia = createPinia()
  setActivePinia(pinia)

  for (const [lang, messages] of [['zh', locales.zh], ['en', locales.en]]) {
    const i18n = createI18n({
      legacy: false,
      locale: lang,
      fallbackLocale: 'zh',
      messages: { [lang]: messages },
      missingWarn: false,
      fallbackWarn: false,
    })

    const { component: VoiceMicButton } = loadSfc(
      'packages/agent/src/components/agentCommon/components/VoiceMicButton.vue',
      `ssr-voice-mic-${lang}`,
      {
        'vue-i18n': { useI18n: () => ({ t: i18n.global.t }) },
        '../composables/useVoiceDictation.js': voiceDictMod,
      },
    )

    // Render VoiceMicButton in listening state with 3 wave bars + silence countdown ring
    const fakeDictation = {
      modelInstalled: ref(true),
      isInstalling: ref(false),
      installProgress: ref(null),
      installError: ref(''),
      isListening: ref(true),
      speaking: ref(true),
      rms: ref(0.12),
      silenceCountdownRatio: ref(0.6),
      downloadPopoverOpen: ref(false),
      permissionDenied: ref(false),
      shortcutLabel: ref('Alt+V'),
      triggerWarmup() {},
      toggleDictation() {},
      startDownloadAndAutoListen() {},
      cancelDownload() {},
      openSystemMicrophoneSettings() {},
      startListening() {},
      flushAndStop() {},
      flushBeforeSend() {},
      flushAndStopOnScopeChange() {},
    }

    const appMic = createSSRApp({
      render: () => h(VoiceMicButton, { dictation: fakeDictation }),
    })
    appMic.use(pinia)
    appMic.use(i18n)
    const micHtml = await renderToString(appMic)
    assert.match(micHtml, /class="voice-mic-btn is-listening is-speaking"/)
    assert.match(micHtml, /class="voice-wave-bars"/)
    assert.match(micHtml, /class="voice-silence-ring"/)
    assert.doesNotMatch(micHtml, /settings\.voice/, `${lang}: no raw i18n keys in VoiceMicButton`)

    // Render VoiceInputSettings 4 cards
    const { component: VoiceInputSettings } = loadSfc(
      'packages/agent/src/components/agentCommon/components/VoiceInputSettings.vue',
      `ssr-voice-settings-${lang}`,
      {
        'vue-i18n': { useI18n: () => ({ t: i18n.global.t }) },
        '../../../stores/useAppPreferencesStore.js': appPrefsStoreMod,
        '../../../stores/useShortcutStore.js': shortcutStoreMod,
        '../../../settings/defaultShortcuts.js': defaultShortcutsMod,
        '../composables/useVoiceDictation.js': voiceDictMod,
      },
    )
    const appSettings = createSSRApp({
      render: () => h(VoiceInputSettings, { embedded: true }),
    })
    appSettings.use(pinia)
    appSettings.use(i18n)
    const settingsHtml = await renderToString(appSettings)
    assert.match(settingsHtml, /SenseVoice-Small \(int8\) \+ Silero VAD/)
    assert.match(settingsHtml, /data-testid="voice-auto-send-toggle"/)
    assert.match(settingsHtml, /data-testid="voice-silence-2000"/)
    assert.match(settingsHtml, /data-testid="voice-silence-3500"/)
    assert.match(settingsHtml, /data-testid="voice-silence-5000"/)
    assert.match(settingsHtml, /data-testid="voice-silence-8000"/)
    assert.match(settingsHtml, /data-testid="voice-silence-0"/)
    assert.match(settingsHtml, /data-testid="voice-vad-pause-350"/)
    assert.match(settingsHtml, /data-testid="voice-vad-pause-550"/)
    assert.match(settingsHtml, /data-testid="voice-vad-pause-800"/)
    assert.match(settingsHtml, /data-testid="voice-vad-pause-1200"/)
    assert.match(settingsHtml, /data-testid="voice-vad-threshold-0\.3"/)
    assert.match(settingsHtml, /data-testid="voice-vad-threshold-0\.45"/)
    assert.match(settingsHtml, /data-testid="voice-vad-threshold-0\.6"/)
    assert.match(settingsHtml, /data-testid="voice-vad-threshold-0\.72"/)
    assert.doesNotMatch(settingsHtml, /data-testid="voice-vad-reset-btn"/, 'reset button hidden when at default 3500/550/0.45')
    assert.match(settingsHtml, /data-testid="voice-shortcut-recorder"/)
    assert.match(settingsHtml, /data-testid="voice-device-select"/)
    assert.match(settingsHtml, /data-testid="voice-idle-hibernate-toggle"/)
    assert.doesNotMatch(settingsHtml, /settings\.voice|shortcuts\./, `${lang}: no raw i18n keys in VoiceInputSettings`)

    // Customizing a VAD parameter reveals the reset button, and resetVoiceVadDefaults restores 3500/550/0.45
    const prefsStore = appPrefsStoreMod.useAppPreferencesStore()
    await prefsStore.updatePreferences({ voiceVadThreshold: 0.72, voiceVadPauseMs: 1200, voiceSilenceTimeoutMs: 2000 })
    const customizedHtml = await renderToString(createSSRApp({
      render: () => h(VoiceInputSettings, { embedded: true }),
    }).use(pinia).use(i18n))
    assert.match(customizedHtml, /data-testid="voice-vad-reset-btn"/)
    await prefsStore.resetVoiceVadDefaults()
    assert.equal(prefsStore.voiceSilenceTimeoutMs, 3500)
    assert.equal(prefsStore.voiceVadPauseMs, 550)
    assert.equal(prefsStore.voiceVadThreshold, 0.45)
  }

  // Verify CliAgentPanelShell and SideAskComposer preserve uncontrolled zero-jank, flushBeforeSend & onAutoSend wiring
  const shellSource = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
  assert.match(shellSource, /<VoiceMicButton[\s\S]{0,200}:dictation="voiceDictation"/)
  assert.match(shellSource, /const voiceDictation = useVoiceDictation\(\{[\s\S]{0,700}onAutoSend:\s*\(\)\s*=>\s*\{\s*void sendMessage\(\)\s*\}/)
  assert.match(shellSource, /await voiceDictation\.flushBeforeSend\(\)/)
  assert.match(shellSource, /voiceDictation\.flushAndStopOnScopeChange\(\)/)
  assert.match(shellSource, /lastInputSyncedValue = str/, 'preserves uncontrolled textarea zero-jank mechanism')

  const sideAskSource = read('packages/agent/src/components/agentCommon/components/SideAskComposer.vue')
  assert.match(sideAskSource, /<VoiceMicButton[\s\S]{0,200}:dictation="voiceDictation"/)
  assert.match(sideAskSource, /const voiceDictation = useVoiceDictation\(\{[\s\S]{0,800}onAutoSend:\s*\(\)\s*=>\s*\{\s*if \(canSend\.value\) void doSend\(\)\s*\}/)
  assert.match(sideAskSource, /await voiceDictation\.flushBeforeSend\(\)/)

  // Verify lightweight Chat InputArea mounts VoiceMicButton inside chat-input-actions (left of send/stop),
  // wires @auto-send="onVoiceAutoSend", flushes speech tail before send, and stops mic on sessionId switch & unmount
  const chatInputSource = read('packages/agent/src/components/chat/InputArea.vue')
  assert.match(chatInputSource, /<VoiceMicButton[\s\S]{0,400}@auto-send="onVoiceAutoSend"/)
  assert.match(chatInputSource, /function onVoiceAutoSend\(\)\s*\{\s*if \(!props\.isStreaming && canSend\.value\) void doSend\(\)\s*\}/)
  assert.match(
    chatInputSource,
    /data-testid="chat-input-actions"[\s\S]{0,200}<VoiceMicButton[\s\S]{0,600}data-testid="chat-send-btn"/,
  )
  assert.match(chatInputSource, /flushBeforeSend\(\)/)
  assert.match(chatInputSource, /flushAndStopOnScopeChange/)
})

test('InputArea mounts VoiceMicButton left of send button, flushes speech before send, and guards sessionId topic switch & unmount', async () => {
  _resetVoiceDictationGlobalsForTest()
  const { createRenderer, h, nextTick, reactive } = require('vue')
  const { loadLocales, loadSfc, translateWith } = await import('./helpers/sfc-ssr.mjs')
  const voiceDictMod = await import('../packages/agent/src/components/agentCommon/composables/useVoiceDictation.js')
  const attachmentsMod = await import('../packages/agent/src/components/agentCommon/composables/useImageAttachments.js')
  const inputHistoryMod = await import('../packages/agent/src/components/agentCommon/composables/useInputHistory.js')
  const autosizeMod = await import('../packages/agent/src/components/agentCommon/composables/useTextareaAutosize.js')
  const sideAskBusMod = await import('../packages/agent/src/components/agentCommon/utils/sideAskBus.mjs')
  const appPrefsStoreMod = await import('../packages/agent/src/stores/useAppPreferencesStore.js')
  const appPrefsMod = await import('../packages/agent/src/settings/appPreferences.mjs')
  const chatPresetsMod = await import('../packages/agent/src/components/chat/chatPresets.mjs')

  const locales = loadLocales()
  const t = translateWith(locales, 'zh')
  const te = (key) => key.split('.').reduce((n, p) => (n == null ? undefined : n[p]), locales.zh) !== undefined
  const pinia = createPinia()
  setActivePinia(pinia)

  const env = createMockVoiceEnvironment({
    installed: true,
    flushText: '轻量对话语音发送闭环。',
  })

  const imageBarMod = loadSfc('packages/agent/src/components/agentCommon/components/ImageAttachmentBar.vue', 'voice-chat-img-bar')
  const { component: VoiceMicButton } = loadSfc(
    'packages/agent/src/components/agentCommon/components/VoiceMicButton.vue',
    'voice-chat-mic-btn',
    {
      'vue-i18n': { useI18n: () => ({ t, te, locale: { value: 'zh-CN' } }) },
      '../composables/useVoiceDictation.js': {
        ...voiceDictMod,
        useVoiceDictation: (opts) => voiceDictMod.useVoiceDictation({
          ...opts,
          electronAPI: env.electronAPI,
          mediaDevices: env.mediaDevices,
          createAudioContext: env.createAudioContext,
        }),
      },
    },
  )
  const { component: InputArea } = loadSfc(
    'packages/agent/src/components/chat/InputArea.vue',
    'voice-chat-input-area',
    {
      'vue-i18n': { useI18n: () => ({ t, te, locale: { value: 'zh-CN' } }) },
      'element-plus': { ElMessage: { warning() {}, success() {}, info() {}, error() {} } },
      '../agentCommon/components/ImageAttachmentBar.vue': imageBarMod.component,
      '../agentCommon/composables/useImageAttachments.js': attachmentsMod,
      '../agentCommon/composables/useInputHistory.js': inputHistoryMod,
      '../agentCommon/composables/useTextareaAutosize.js': autosizeMod,
      '../agentCommon/utils/sideAskBus.mjs': sideAskBusMod,
      '../../stores/useAppPreferencesStore.js': appPrefsStoreMod,
      '../../settings/appPreferences.mjs': appPrefsMod,
      './chatPresets.mjs': chatPresetsMod,
    },
  )

  function makeEl(tag) {
    return {
      nodeType: 1,
      tag,
      props: {},
      propListeners: {},
      domListeners: {},
      style: {},
      value: '',
      selectionStart: 0,
      selectionEnd: 0,
      scrollHeight: 24,
      children: [],
      parentNode: null,
      focus() {},
      setSelectionRange(s, e) {
        this.selectionStart = s
        this.selectionEnd = e
      },
      contains(target) {
        let cur = target
        while (cur) {
          if (cur === this) return true
          cur = cur.parentNode
        }
        return false
      },
      getBoundingClientRect() {
        return { top: 200, bottom: 228, left: 100, right: 240, width: 140, height: 28 }
      },
      addEventListener(type, fn) {
        if (!this.domListeners[type]) this.domListeners[type] = new Set()
        this.domListeners[type].add(fn)
      },
      removeEventListener(type, fn) {
        this.domListeners[type]?.delete(fn)
      },
    }
  }

  const teleportBody = makeEl('body')
  const renderer = createRenderer({
    createElement: makeEl,
    createText: text => ({ nodeType: 3, text: String(text ?? ''), parentNode: null }),
    createComment: text => ({ nodeType: 8, text: String(text ?? ''), parentNode: null }),
    setText(n, text) { n.text = String(text ?? '') },
    setElementText(el, text) { el.children = text ? [{ nodeType: 3, text: String(text), parentNode: el }] : [] },
    insert(child, parent, anchor = null) {
      if (!child || !parent) return
      if (child.parentNode) {
        const old = child.parentNode.children.indexOf(child)
        if (old >= 0) child.parentNode.children.splice(old, 1)
      }
      child.parentNode = parent
      const idx = anchor ? parent.children.indexOf(anchor) : -1
      if (idx >= 0) parent.children.splice(idx, 0, child)
      else parent.children.push(child)
    },
    remove(child) {
      if (!child?.parentNode) return
      const idx = child.parentNode.children.indexOf(child)
      if (idx >= 0) child.parentNode.children.splice(idx, 1)
      child.parentNode = null
    },
    parentNode: n => n?.parentNode || null,
    nextSibling(n) {
      const p = n?.parentNode
      if (!p) return null
      const i = p.children.indexOf(n)
      return i >= 0 && i + 1 < p.children.length ? p.children[i + 1] : null
    },
    querySelector: sel => (sel === 'body' ? teleportBody : null),
    setScopeId(el, id) { el.props[id] = '' },
    cloneNode(el) {
      const copy = makeEl(el.tag || 'div')
      copy.props = { ...el.props }
      return copy
    },
    insertStaticContent(content, parent) {
      const el = makeEl('static')
      el.parentNode = parent
      parent?.children.push(el)
      return [el, el]
    },
    patchProp(el, key, _prev, next) {
      if (key.startsWith('on') && key.length > 2) {
        const ev = key.slice(2).toLowerCase()
        el.propListeners[ev] = next ? new Set(Array.isArray(next) ? next : [next]) : new Set()
        el.props[key] = next
      } else if (key === 'value') {
        el.value = next == null ? '' : String(next)
        el.selectionStart = el.value.length
        el.selectionEnd = el.value.length
        el.props.value = next
      } else if (key === 'class') {
        el.props.class = Array.isArray(next)
          ? next.filter(Boolean).join(' ')
          : (typeof next === 'object' && next
              ? Object.entries(next).filter(([, v]) => v).map(([k]) => k).join(' ')
              : String(next || ''))
      } else if (key === 'style' && next && typeof next === 'object') {
        Object.assign(el.style, next)
      } else {
        el.props[key] = next
      }
    },
  })

  const findAll = (n, pred, out = []) => {
    if (!n || n.nodeType !== 1) return out
    if (pred(n)) out.push(n)
    for (const c of n.children || []) findAll(c, pred, out)
    return out
  }
  const fire = (n, type, extra = {}) => {
    const ev = { type, target: n, currentTarget: n, preventDefault() {}, stopPropagation() {}, ...extra }
    for (const fn of n.propListeners?.[type] || []) if (typeof fn === 'function') fn(ev)
    for (const fn of n.domListeners?.[type] || []) if (typeof fn === 'function') fn(ev)
  }
  const flush = async (ms = 0) => {
    if (ms > 0) await new Promise(r => setTimeout(r, ms))
    await nextTick()
    await Promise.resolve()
    await nextTick()
  }

  const savedGlobals = {
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    requestAnimationFrame: Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame'),
    cancelAnimationFrame: Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame'),
  }

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() { return true },
      electronAPI: {
        ...env.electronAPI,
        chatListChannels: async () => ({ channels: [], totalProviders: 0 }),
      },
    },
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      body: teleportBody,
      addEventListener() {},
      removeEventListener() {},
      querySelector: sel => (sel === 'body' ? teleportBody : null),
    },
  })
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, writable: true, value: cb => setTimeout(cb, 0) })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, writable: true, value: id => clearTimeout(id) })

  const savedRaf = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame')
  const savedCaf = Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame')
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, writable: true, value: cb => setTimeout(cb, 0) })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, writable: true, value: id => clearTimeout(id) })

  try {
    const state = reactive({ sessionId: 'topic-1', isStreaming: false })
    const sentPayloads = []
    const root = makeEl('div')
    const StubChild = { render: () => h('div') }
    const app = renderer.createApp({
      render: () => h(InputArea, {
        sessionId: state.sessionId,
        isStreaming: state.isStreaming,
        onSend: (text, images, files) => sentPayloads.push({ text, images, files }),
      }),
    })
    app.use(pinia)
    app.config.globalProperties.$t = t
    app.component('VoiceMicButton', VoiceMicButton)
    app.component('ModelPalette', StubChild)
    app.component('ComposerQuotaPopover', StubChild)
    app.mount(root)
    await flush(15)

    // 1) VoiceMicButton is mounted inside chat-input-actions to the left of chat-send-btn
    const actionsBox = findAll(root, n => n.props?.['data-testid'] === 'chat-input-actions')[0]
    assert.ok(actionsBox, 'chat-input-actions container exists')
    const actionButtons = findAll(
      actionsBox,
      n => n.props?.['data-testid'] === 'voice-mic-btn' || n.props?.['data-testid'] === 'chat-send-btn',
    )
    assert.deepEqual(
      actionButtons.map(n => n.props['data-testid']),
      ['voice-mic-btn', 'chat-send-btn'],
      'VoiceMicButton must sit to the left of send button inside chat-input-actions',
    )

    // 2) Recording with empty text enables send button; clicking send calls flushBeforeSend() and emits finalized text
    const [micBtn, sendBtn] = actionButtons
    assert.equal(sendBtn.props.disabled, true, 'send button disabled when idle and empty')
    fire(micBtn, 'click')
    await flush(15)
    assert.equal(env.calls.startSession.length, 1)
    assert.equal(sendBtn.props.disabled, false, 'send button enabled while voice dictation is listening')

    const sid1 = env.calls.startSession[0]
    env.emitVoiceEvent({ type: 'partial', sessionId: sid1, utteranceId: 1, text: '轻量对话语音' })
    await flush()

    fire(sendBtn, 'click')
    await flush(20)
    assert.equal(env.calls.flushSession.length, 1, 'flushBeforeSend called before emitting send')
    assert.equal(sentPayloads.length, 1)
    assert.equal(sentPayloads[0].text, '轻量对话语音发送闭环。')

    // 3) Switching sessionId while recording stops mic immediately and isolates topic drafts (zero crosstalk)
    fire(micBtn, 'click')
    await flush(15)
    const sid2 = env.calls.startSession[1]
    env.emitVoiceEvent({ type: 'partial', sessionId: sid2, utteranceId: 1, text: '话题一未发完的语音' })
    await flush()

    state.sessionId = 'topic-2'
    await flush(15)

    // Late final packet from topic-1 session must never leak into topic-2
    env.emitVoiceEvent({ type: 'final', sessionId: sid2, utteranceId: 1, text: '绝不能串入新话题！' })
    await flush()

    const textarea = findAll(root, n => n.tag === 'textarea')[0]
    assert.equal(textarea.value, '', 'new topic-2 draft remains completely clean')
    assert.equal(env.calls.stopSession.at(-1)?.reason, 'scope-change')

    // Switch back to topic-1 -> original dictated text is preserved intact!
    state.sessionId = 'topic-1'
    await flush(15)
    assert.equal(textarea.value, '话题一未发完的语音')

    // 4) VAD silence-timeout auto-send on InputArea: automatically sends with sendingSessionId,
    //    whereas manual click stop keeps text in draft without auto-sending!
    state.sessionId = 'topic-auto'
    await flush(15)
    fire(micBtn, 'click')
    await flush(15)
    const sidAuto = env.calls.startSession.at(-1)
    env.emitVoiceEvent({ type: 'vad', sessionId: sidAuto, rms: 0.1, db: -20, speaking: true })
    env.emitVoiceEvent({ type: 'partial', sessionId: sidAuto, utteranceId: 1, text: '豆包式自动发送' })
    env.emitVoiceEvent({ type: 'vad', sessionId: sidAuto, rms: 0.001, db: -60, speaking: false })
    await flush()

    // Manual click stop first: must NOT auto-send, keeps text in textarea for editing
    const sentBeforeManual = sentPayloads.length
    fire(micBtn, 'click')
    await flush(25)
    assert.equal(sentPayloads.length, sentBeforeManual, 'manual click stop must never auto-send')
    assert.equal(textarea.value, '轻量对话语音发送闭环。')

    // Now start again, speak, and wait past default 3500ms silence timeout -> auto-sends!
    // Wait or drive silence timeout via real timer with short preference (2000ms) or store patch
    const prefsStore = appPrefsStoreMod.useAppPreferencesStore()
    await prefsStore.updatePreferences({ voiceAutoSend: true, voiceSilenceTimeoutMs: 2000 })
    // Re-open mic and let 2000ms silence-timeout fire naturally (or via exposed VoiceMicButton ref)
    fire(micBtn, 'click')
    await flush(15)
    const sidAuto2 = env.calls.startSession.at(-1)
    env.emitVoiceEvent({ type: 'final', sessionId: sidAuto2, utteranceId: 1, text: '说完停顿自动发。' })
    await flush(2150)
    assert.equal(sentPayloads.length, sentBeforeManual + 1, 'InputArea auto-sends on VAD silence-timeout')
    assert.match(sentPayloads.at(-1).text, /说完停顿自动发/)
    assert.equal(textarea.value, '', 'draft cleared after InputArea auto-send')

    app.unmount()
  } finally {
    _resetVoiceDictationGlobalsForTest()
    _resetLiveAppPreferencesForTest(DEFAULT_APP_PREFERENCES)
    for (const [k, desc] of Object.entries(savedGlobals)) {
      if (desc) Object.defineProperty(globalThis, k, desc)
      else delete globalThis[k]
    }
  }
})

// ── 6. VAD 静音自动发送四重防误发护栏、vadConfig 动态透传与 SideAskComposer 端到端闭环 ──

test('auto-send 4-guardrail safety: triggers ONLY on silence-timeout with recognized speech & voiceAutoSend=true, never on empty timeout, noise-only VAD, manual/shortcut stop, or disabled toggle, and forwards vadConfig', async (t) => {
  _resetVoiceDictationGlobalsForTest()
  _resetLiveAppPreferencesForTest(DEFAULT_APP_PREFERENCES)

  let fakeNow = 1000
  let autoSendEnabled = true
  let vadThreshold = 0.72
  let vadPauseMs = 1200
  let silenceMs = 3500
  let currentScope = 'scope-1'
  let text = ''
  const autoSentTexts = []

  const env = createMockVoiceEnvironment({
    installed: true,
    flushText: '',
  })
  const el = createMockTextarea('', 0)

  const dictation = useVoiceDictation({
    getTextarea: () => el,
    getText: () => text,
    setText: (val, caret) => {
      text = val
      el.value = val
      el.setSelectionRange(caret, caret)
    },
    getScopeKey: () => currentScope,
    onAutoSend: (finalText) => {
      autoSentTexts.push(finalText)
    },
    getAutoSend: () => autoSendEnabled,
    getSilenceTimeoutMs: () => silenceMs,
    getVadThreshold: () => vadThreshold,
    getVadPauseMs: () => vadPauseMs,
    now: () => fakeNow,
    electronAPI: env.electronAPI,
    mediaDevices: env.mediaDevices,
    createAudioContext: env.createAudioContext,
  })
  t.after(() => {
    dictation.dispose()
    _resetVoiceDictationGlobalsForTest()
    _resetLiveAppPreferencesForTest(DEFAULT_APP_PREFERENCES)
  })

  // Case 1: Forwards dynamic vadConfig to voiceStartSession AND auto-sends on silence-timeout with recognized speech
  const s1 = await dictation.startListening({ mode: 'continuous' })
  assert.equal(s1.ok, true)
  assert.deepEqual(env.calls.startSessionPayloads.at(-1), {
    sessionId: s1.sessionId,
    vadConfig: {
      threshold: 0.72,
      minSilenceDurationMs: 1200,
    },
  })

  fakeNow = 1500
  env.emitVoiceEvent({ type: 'vad', sessionId: s1.sessionId, rms: 0.12, db: -18, speaking: true })
  env.emitVoiceEvent({ type: 'partial', sessionId: s1.sessionId, utteranceId: 1, text: '帮我重构这段逻辑' })
  env.emitVoiceEvent({ type: 'final', sessionId: s1.sessionId, utteranceId: 1, text: '帮我重构这段逻辑。' })
  fakeNow = 2000
  env.emitVoiceEvent({ type: 'vad', sessionId: s1.sessionId, rms: 0.001, db: -60, speaking: false })

  // 3500ms silence -> triggers silence-timeout -> auto-sends!
  fakeNow = 5500
  dictation.tickSilenceTimer(fakeNow)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(dictation.isListening.value, false)
  assert.deepEqual(autoSentTexts, ['帮我重构这段逻辑。'])

  // Case 2: Existing hand-typed draft + mic opened with ZERO speech (and even ambient noise shaking VAD speaking=true!) -> NEVER auto-sends old draft!
  autoSentTexts.length = 0
  text = '手打的未写完重要草稿'
  el.value = text
  el.setSelectionRange(text.length, text.length)
  fakeNow = 10000
  const s2 = await dictation.startListening({ mode: 'continuous' })
  // Ambient noise shakes VAD speaking=true -> false, but recognizer produces NO text
  fakeNow = 10500
  env.emitVoiceEvent({ type: 'vad', sessionId: s2.sessionId, rms: 0.04, db: -28, speaking: true })
  fakeNow = 10800
  env.emitVoiceEvent({ type: 'vad', sessionId: s2.sessionId, rms: 0.001, db: -60, speaking: false })
  fakeNow = 10800 + 3500
  dictation.tickSilenceTimer(fakeNow)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(dictation.isListening.value, false)
  assert.deepEqual(autoSentTexts, [], 'noise-only or empty silence-timeout MUST NEVER auto-send existing hand-typed draft!')
  assert.equal(text, '手打的未写完重要草稿')

  // Case 3: Manual click stop / shortcut-toggle / PTT release / worker-error -> keeps text for editing, NEVER auto-sends!
  for (const manualReason of ['manual', 'shortcut-toggle', 'ptt-release', 'preempted']) {
    text = ''
    el.value = ''
    fakeNow += 10000
    const s = await dictation.startListening({ mode: 'continuous' })
    env.emitVoiceEvent({ type: 'final', sessionId: s.sessionId, utteranceId: 1, text: `语音内容-${manualReason}` })
    await dictation.flushAndStop(manualReason)
    assert.deepEqual(autoSentTexts, [], `reason="${manualReason}" must keep text without auto-sending`)
    assert.equal(text, `语音内容-${manualReason}`)
  }

  // Case 4: voiceAutoSend = false -> silence-timeout stops mic and keeps text in composer without auto-sending!
  autoSendEnabled = false
  text = ''
  el.value = ''
  fakeNow = 90000
  vadThreshold = 0.3
  vadPauseMs = 350
  const s4 = await dictation.startListening({ mode: 'continuous' })
  assert.deepEqual(env.calls.startSessionPayloads.at(-1).vadConfig, {
    threshold: 0.3,
    minSilenceDurationMs: 350,
  })
  env.emitVoiceEvent({ type: 'final', sessionId: s4.sessionId, utteranceId: 1, text: '关闭自动发送时只留文字。' })
  fakeNow = 94000
  dictation.tickSilenceTimer(fakeNow)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(dictation.isListening.value, false)
  assert.deepEqual(autoSentTexts, [], 'voiceAutoSend=false must not auto-send on silence-timeout')
  assert.equal(text, '关闭自动发送时只留文字。')
})

test('SideAskComposer auto-sends dictated question on VAD silence-timeout and keeps draft on manual stop', async () => {
  _resetVoiceDictationGlobalsForTest()
  _resetLiveAppPreferencesForTest(DEFAULT_APP_PREFERENCES)

  const { createRenderer, h, nextTick } = require('vue')
  const { loadLocales, loadSfc, translateWith } = await import('./helpers/sfc-ssr.mjs')
  const voiceDictMod = await import('../packages/agent/src/components/agentCommon/composables/useVoiceDictation.js')
  const attachmentsMod = await import('../packages/agent/src/components/agentCommon/composables/useImageAttachments.js')
  const autosizeMod = await import('../packages/agent/src/components/agentCommon/composables/useTextareaAutosize.js')
  const appPrefsStoreMod = await import('../packages/agent/src/stores/useAppPreferencesStore.js')
  const appPrefsMod = await import('../packages/agent/src/settings/appPreferences.mjs')

  const locales = loadLocales()
  const t = translateWith(locales, 'zh')
  const pinia = createPinia()
  setActivePinia(pinia)

  let fakeNow = 1000
  let capturedDictation = null
  const env = createMockVoiceEnvironment({ installed: true })

  const imageBarMod = loadSfc('packages/agent/src/components/agentCommon/components/ImageAttachmentBar.vue', 'side-ask-auto-img')
  const { component: VoiceMicButton } = loadSfc(
    'packages/agent/src/components/agentCommon/components/VoiceMicButton.vue',
    'side-ask-auto-mic',
    {
      'vue-i18n': { useI18n: () => ({ t }) },
      '../composables/useVoiceDictation.js': voiceDictMod,
    },
  )
  const { component: SideAskComposer } = loadSfc(
    'packages/agent/src/components/agentCommon/components/SideAskComposer.vue',
    'side-ask-auto-composer',
    {
      './ImageAttachmentBar.vue': imageBarMod.component,
      './VoiceMicButton.vue': VoiceMicButton,
      '../composables/useImageAttachments.js': attachmentsMod,
      '../composables/useTextareaAutosize.js': autosizeMod,
      '../composables/useVoiceDictation.js': {
        ...voiceDictMod,
        useVoiceDictation: (opts) => {
          const inst = voiceDictMod.useVoiceDictation({
            ...opts,
            now: () => fakeNow,
            electronAPI: env.electronAPI,
            mediaDevices: env.mediaDevices,
            createAudioContext: env.createAudioContext,
          })
          capturedDictation = inst
          return inst
        },
      },
      '../../../stores/useAppPreferencesStore.js': appPrefsStoreMod,
      '../../../settings/appPreferences.mjs': appPrefsMod,
    },
  )

  function makeEl(tag) {
    return {
      nodeType: 1,
      tag,
      props: {},
      propListeners: {},
      domListeners: {},
      style: {},
      value: '',
      selectionStart: 0,
      selectionEnd: 0,
      scrollHeight: 22,
      children: [],
      parentNode: null,
      focus() {},
      setSelectionRange(s, e) { this.selectionStart = s; this.selectionEnd = e },
      contains(target) {
        let cur = target
        while (cur) {
          if (cur === this) return true
          cur = cur.parentNode
        }
        return false
      },
      addEventListener(type, fn) {
        if (!this.domListeners[type]) this.domListeners[type] = new Set()
        this.domListeners[type].add(fn)
      },
      removeEventListener(type, fn) {
        this.domListeners[type]?.delete(fn)
      },
    }
  }

  const teleportBody = makeEl('body')
  const renderer = createRenderer({
    createElement: makeEl,
    createText: text => ({ nodeType: 3, text: String(text ?? ''), parentNode: null }),
    createComment: text => ({ nodeType: 8, text: String(text ?? ''), parentNode: null }),
    setText(n, text) { n.text = String(text ?? '') },
    setElementText(el, text) { el.children = text ? [{ nodeType: 3, text: String(text), parentNode: el }] : [] },
    insert(child, parent, anchor = null) {
      if (!child || !parent) return
      if (child.parentNode) {
        const old = child.parentNode.children.indexOf(child)
        if (old >= 0) child.parentNode.children.splice(old, 1)
      }
      child.parentNode = parent
      const idx = anchor ? parent.children.indexOf(anchor) : -1
      if (idx >= 0) parent.children.splice(idx, 0, child)
      else parent.children.push(child)
    },
    remove(child) {
      if (!child?.parentNode) return
      const idx = child.parentNode.children.indexOf(child)
      if (idx >= 0) child.parentNode.children.splice(idx, 1)
      child.parentNode = null
    },
    parentNode: n => n?.parentNode || null,
    nextSibling(n) {
      const p = n?.parentNode
      if (!p) return null
      const i = p.children.indexOf(n)
      return i >= 0 && i + 1 < p.children.length ? p.children[i + 1] : null
    },
    querySelector: sel => (sel === 'body' ? teleportBody : null),
    setScopeId(el, id) { el.props[id] = '' },
    cloneNode(el) {
      const copy = makeEl(el.tag || 'div')
      copy.props = { ...el.props }
      return copy
    },
    insertStaticContent(_content, parent) {
      const el = makeEl('static')
      el.parentNode = parent
      parent?.children.push(el)
      return [el, el]
    },
    patchProp(el, key, _prev, next) {
      if (key.startsWith('on') && key.length > 2) {
        const ev = key.slice(2).toLowerCase()
        el.propListeners[ev] = next ? new Set(Array.isArray(next) ? next : [next]) : new Set()
        el.props[key] = next
      } else if (key === 'value') {
        el.value = next == null ? '' : String(next)
        el.selectionStart = el.value.length
        el.selectionEnd = el.value.length
        el.props.value = next
      } else if (key === 'class') {
        el.props.class = Array.isArray(next)
          ? next.filter(Boolean).join(' ')
          : (typeof next === 'object' && next
              ? Object.entries(next).filter(([, v]) => v).map(([k]) => k).join(' ')
              : String(next || ''))
      } else if (key === 'style' && next && typeof next === 'object') {
        Object.assign(el.style, next)
      } else {
        el.props[key] = next
      }
    },
  })

  const savedGlobals = {
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    requestAnimationFrame: Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame'),
    cancelAnimationFrame: Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame'),
  }
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: {
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() { return true },
      electronAPI: env.electronAPI,
    },
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      body: teleportBody,
      addEventListener() {},
      removeEventListener() {},
      querySelector: sel => (sel === 'body' ? teleportBody : null),
    },
  })
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, writable: true, value: cb => setTimeout(cb, 0) })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, writable: true, value: id => clearTimeout(id) })

  try {
    const sentSideQuestions = []
    const root = makeEl('div')
    const app = renderer.createApp({
      render: () => h(SideAskComposer, {
        scopeKey: 'tab-1',
        hasActiveTab: true,
        active: true,
        onSend: (payload) => sentSideQuestions.push(payload),
      }),
    })
    app.use(pinia)
    app.config.globalProperties.$t = t
    app.mount(root)
    await nextTick()

    assert.ok(capturedDictation, 'SideAskComposer initialized useVoiceDictation')
    const started = await capturedDictation.startListening({ mode: 'continuous' })
    assert.equal(started.ok, true)

    fakeNow = 1500
    env.emitVoiceEvent({
      type: 'final',
      sessionId: started.sessionId,
      utteranceId: 1,
      text: '侧边追问语音自动发送测试？',
    })
    await nextTick()

    // Advance past default 3500ms silence timeout -> SideAskComposer automatically sends and clears draft!
    fakeNow = 1500 + 3600
    capturedDictation.tickSilenceTimer(fakeNow)
    await new Promise((r) => setTimeout(r, 25))
    await nextTick()

    assert.equal(sentSideQuestions.length, 1)
    assert.equal(sentSideQuestions[0].question, '侧边追问语音自动发送测试？')

    // Manual stop on SideAskComposer keeps draft in textarea and does NOT auto-send
    fakeNow = 10000
    const startedManual = await capturedDictation.startListening({ mode: 'continuous' })
    env.emitVoiceEvent({
      type: 'final',
      sessionId: startedManual.sessionId,
      utteranceId: 1,
      text: '手动停麦保留修改',
    })
    await capturedDictation.flushAndStop('manual')
    await nextTick()
    assert.equal(sentSideQuestions.length, 1, 'manual stop on SideAskComposer does not auto-send')

    app.unmount()
  } finally {
    _resetVoiceDictationGlobalsForTest()
    _resetLiveAppPreferencesForTest(DEFAULT_APP_PREFERENCES)
    for (const [k, desc] of Object.entries(savedGlobals)) {
      if (desc) Object.defineProperty(globalThis, k, desc)
      else delete globalThis[k]
    }
  }
})
