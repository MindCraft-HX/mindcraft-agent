import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ref } from 'vue'

/**
 * 任务结束提示取证（beta.51）单测。
 *
 * 用户反馈"任务结束时提示状态和提示音时有时无"，修过多次没定位到——因为提示
 * 链路此前不留任何事实。本测试锁定三件事：
 *   1. 主进程：只收白名单事件 / 白名单字段，截断、限幅、脱敏、限频，永不抛错；
 *   2. 渲染端：提示音播放事实（音频上下文状态 / resume 耗时 / resume 卡住）与
 *      完成提醒判定事实如实上报；
 *   3. 只记录不改行为：闸门、播放、提醒判定的副作用与之前完全一致。
 */

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const {
  sanitizeNotifyDiagnostic,
  logNotifyDiagnostic,
  registerNotifyDiagnosticIpc,
  _setRunLifecycleLogPathForTest,
  _resetNotifyDiagRateForTest,
} = require('../packages/agent/electron/agentRunLifecycleLog')
const { CORE_CHANNELS } = require('../packages/agent/shared/ipcChannels')

// ── 测试环境：最小的 window / AudioContext 假实现 ──────────────────────────

const sentDiag = []

function createFakeAudioContext() {
  const ctx = {
    state: 'suspended',
    currentTime: 0,
    destination: {},
    oscillators: [],
    resumeImpl: async () => { ctx.state = 'running' },
    async resume() { return ctx.resumeImpl() },
    createOscillator() {
      const osc = {
        type: '',
        frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {},
        start() {},
        stop() {},
      }
      ctx.oscillators.push(osc)
      return osc
    },
    createGain() {
      return {
        gain: { cancelScheduledValues() {}, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {},
      }
    },
  }
  return ctx
}

const fakeAudio = createFakeAudioContext()
let audioContextConstructions = 0
globalThis.window = {
  addEventListener() {},
  AudioContext: function AudioContext() { audioContextConstructions++; return fakeAudio },
  electronAPI: {
    logNotifyDiagnostic: (payload) => { sentDiag.push(payload) },
  },
}

const { playToneSequence } = await import('../packages/agent/src/components/agentCommon/utils/notificationAudio.js')
const { playDoneSound } = await import('../packages/agent/src/components/agentCommon/utils/playDoneSound.js')
const { soundDiagnostic, logSoundGate, logTaskDone } = await import(
  '../packages/agent/src/components/agentCommon/utils/notifyDiagnostic.js'
)

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

function resetAudio({ state = 'running', resumeImpl } = {}) {
  sentDiag.length = 0
  fakeAudio.oscillators.length = 0
  fakeAudio.state = state
  fakeAudio.resumeImpl = resumeImpl || (async () => { fakeAudio.state = 'running' })
}

// ── 主进程：白名单 / 截断 / 限幅 / 脱敏 ───────────────────────────────────

test('sanitizeNotifyDiagnostic keeps only registered fields and coerces nothing', () => {
  const out = sanitizeNotifyDiagnostic({
    event: 'ui:notify-sound',
    panel: 'claudeCode',
    agent: 'claudeCode',
    chatKey: 'x'.repeat(200),
    kind: 'completed',
    gate: 'ok',
    ctxBefore: 'suspended',
    ctxAfter: 'running',
    vis: 'visible',
    reason: 'completed',
    err: '  NotAllowedError:   document\n not   allowed  ',
    hasOut: true,
    resumed: true,
    resumeStuck: false,
    focus: false,
    hasTab: true,
    hasOwner: false,
    ownerActive: false,
    panelActive: true,
    notified: false,
    resumeMs: 12.4,
    ageMs: -5,
    tones: 2.6,
    unknownField: 'must be dropped',
    nested: { apiKey: 'must be dropped' },
    // 类型不符的字段一律丢弃（不做字符串/布尔转换）
    extraTruthy: 'yes',
    extraNumeric: '12',
  })

  assert.equal(out.event, 'ui:notify-sound')
  assert.equal(out.chatKey.length, 80, 'text clipped to 80 chars')
  assert.equal(out.err, 'NotAllowedError: document not allowed', 'whitespace collapsed')
  assert.equal(out.hasOut, true)
  assert.equal(out.hasOwner, false, 'false is kept (it is a recorded fact)')
  assert.equal(out.resumeMs, 12, 'numbers rounded')
  assert.equal(out.ageMs, 0, 'negative clamped to 0')
  assert.equal(out.tones, 3)
  assert.equal(out.ctxAfter, 'running')
  assert.equal('unknownField' in out, false)
  assert.equal('nested' in out, false)
  assert.equal('extraTruthy' in out, false)
  assert.equal('extraNumeric' in out, false)
})

test('sanitizeNotifyDiagnostic rejects unknown events and non-object payloads', () => {
  assert.equal(sanitizeNotifyDiagnostic(null), null)
  assert.equal(sanitizeNotifyDiagnostic(undefined), null)
  assert.equal(sanitizeNotifyDiagnostic('ui:notify-sound'), null)
  assert.equal(sanitizeNotifyDiagnostic(42), null)
  assert.equal(sanitizeNotifyDiagnostic([{ event: 'ui:notify-sound' }]), null)
  assert.equal(sanitizeNotifyDiagnostic({}), null)
  assert.equal(sanitizeNotifyDiagnostic({ event: 'claude:run-end', chatKey: 'x' }), null,
    'cannot be used to forge run lifecycle events')
  assert.equal(sanitizeNotifyDiagnostic({ event: { toString: () => 'ui:task-done' } })?.event, 'ui:task-done')
})

test('sanitizeNotifyDiagnostic drops non-finite numbers and redacts secret-looking text', () => {
  const out = sanitizeNotifyDiagnostic({
    event: 'ui:notify-sound',
    resumeMs: Number.NaN,
    ageMs: Number.POSITIVE_INFINITY,
    err: 'Authorization: Bearer abc',
    gate: 'ok',
  })
  assert.equal('resumeMs' in out, false)
  assert.equal('ageMs' in out, false)
  assert.equal(out.err, '[redacted]')
  assert.equal(out.gate, 'ok')
})

// ── 主进程：落盘 / 永不抛错 / 通道注册 / 限频 ─────────────────────────────

const tempDirsToCleanup = []
function useTempLog() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-notify-diag-'))
  tempDirsToCleanup.push(dir)
  const logPath = path.join(dir, 'agent-run-lifecycle.log')
  _setRunLifecycleLogPathForTest(logPath)
  _resetNotifyDiagRateForTest()
  return logPath
}
process.on('exit', () => {
  for (const dir of tempDirsToCleanup) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch (_) {}
  }
})

function readLogLines(logPath) {
  return fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean)
}

test('logNotifyDiagnostic appends one JSON line to the lifecycle log', () => {
  const logPath = useTempLog()

  const ok = logNotifyDiagnostic({
    event: 'ui:notify-sound',
    panel: 'claudeCode',
    chatKey: 'session-1',
    gate: 'ok',
    ctxBefore: 'suspended',
    resumed: true,
    resumeMs: 8,
    ctxAfter: 'running',
    tones: 2,
    vis: 'visible',
    focus: true,
    hasOut: true,
  })

  assert.equal(ok, true)
  const lines = readLogLines(logPath)
  assert.equal(lines.length, 1)
  const entry = JSON.parse(lines[0])
  assert.equal(entry.event, 'ui:notify-sound')
  assert.equal(typeof entry.t, 'string')
  assert.ok(!Number.isNaN(Date.parse(entry.t)))
  assert.equal(entry.ctxBefore, 'suspended')
  assert.equal(entry.resumeMs, 8)
  assert.equal(entry.ctxAfter, 'running')
  assert.equal(entry.tones, 2)
})

test('logNotifyDiagnostic never throws and writes nothing for bad payloads', () => {
  const logPath = useTempLog()

  for (const bad of [null, undefined, 1, 'x', [], () => {}, { event: 'nope' }, Object.create(null)]) {
    assert.doesNotThrow(() => logNotifyDiagnostic(bad))
    assert.equal(logNotifyDiagnostic(bad), false)
  }
  // payload 本身的 getter 抛错也不能影响调用方
  const hostile = {}
  Object.defineProperty(hostile, 'event', { get() { throw new Error('boom') } })
  assert.equal(logNotifyDiagnostic(hostile), false)
  assert.equal(fs.existsSync(logPath), false, 'nothing written')
})

test('registerNotifyDiagnosticIpc wires the one-way channel to the lifecycle log', () => {
  const logPath = useTempLog()

  const listeners = new Map()
  const fakeIpcMain = {
    on: (channel, handler) => {
      listeners.set(channel, [...(listeners.get(channel) || []), handler])
    },
    handle: () => {},
  }

  assert.equal(registerNotifyDiagnosticIpc(fakeIpcMain), true)
  assert.equal(listeners.size, 1)
  const handlers = listeners.get(CORE_CHANNELS.NOTIFY_DIAGNOSTIC_LOG)
  assert.equal(CORE_CHANNELS.NOTIFY_DIAGNOSTIC_LOG, 'notify-diagnostic-log')
  assert.equal(handlers.length, 1)

  handlers[0]({ sender: {} }, { event: 'ui:task-done', agent: 'codex', chatKey: 'sess-9', notified: true })
  handlers[0]({ sender: {} }, { event: 'nope' })
  handlers[0]({ sender: {} }, undefined)

  const lines = readLogLines(logPath)
  assert.equal(lines.length, 1)
  assert.equal(JSON.parse(lines[0]).chatKey, 'sess-9')

  assert.equal(registerNotifyDiagnosticIpc(null), false)
  assert.equal(registerNotifyDiagnosticIpc({}), false)
})

test('rate limit: at most 200 lines per minute; drop count is reported in the next window', async (t) => {
  const logPath = useTempLog()
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })

  let accepted = 0
  let dropped = 0
  for (let i = 0; i < 250; i++) {
    if (logNotifyDiagnostic({ event: 'ui:task-done', agent: 'codex', chatKey: `sess-${i}` })) accepted++
    else dropped++
  }
  assert.equal(accepted, 200)
  assert.equal(dropped, 50)
  assert.equal(readLogLines(logPath).length, 200, 'dropped lines never reach the log')

  t.mock.timers.tick(61 * 1000)
  assert.equal(logNotifyDiagnostic({ event: 'ui:task-done', agent: 'codex', chatKey: 'next-window' }), true)

  const lines = readLogLines(logPath)
  assert.equal(lines.length, 202)
  const droppedEntry = JSON.parse(lines[200])
  assert.equal(droppedEntry.event, 'ui:notify-diag-dropped')
  assert.equal(droppedEntry.dropped, 50)
  assert.equal(JSON.parse(lines[201]).chatKey, 'next-window')
})

// ── 渲染端：提示音播放事实 ─────────────────────────────────────────────────

const doneEvent = {
  agent: 'claudeCode',
  domain: 'agent.turn.terminal',
  chatKey: 'session-1',
  timestamp: new Date().toISOString(),
  terminal: { kind: 'completed', hasAssistantOutput: true },
}

test('soundDiagnostic / logSoundGate / logTaskDone build the expected payloads', () => {
  sentDiag.length = 0

  const base = soundDiagnostic('claudeCode', doneEvent)
  assert.equal(base.event, 'ui:notify-sound')
  assert.equal(base.panel, 'claudeCode')
  assert.equal(base.agent, 'claudeCode')
  assert.equal(base.chatKey, 'session-1')
  assert.equal(base.kind, 'completed')
  assert.equal(base.hasOut, true)
  assert.equal(base.gate, 'ok')
  assert.equal(typeof base.ageMs, 'number')
  assert.ok(base.ageMs >= 0)

  logSoundGate('codex', { ...doneEvent, agent: 'codex', terminal: { kind: 'failed', hasAssistantOutput: false } }, 'duplicate')
  logTaskDone({ agent: 'codex', chatKey: 'session-2', reason: 'completed', hasTab: true, hasOwner: true, ownerActive: false, panelActive: false, notified: true })

  assert.equal(sentDiag.length, 2)
  assert.equal(sentDiag[0].panel, 'codex')
  assert.equal(sentDiag[0].kind, 'failed')
  assert.equal(sentDiag[0].hasOut, false)
  assert.equal(sentDiag[0].gate, 'duplicate')
  assert.deepEqual(sentDiag[1], {
    event: 'ui:task-done',
    agent: 'codex',
    chatKey: 'session-2',
    reason: 'completed',
    hasTab: true,
    hasOwner: true,
    ownerActive: false,
    panelActive: false,
    notified: true,
  })

  // 每次结束还会来一条 agent.run.done（按设计不放行）：不是"没响"的线索，不记
  const count = sentDiag.length
  logSoundGate('claudeCode', { ...doneEvent, domain: 'agent.run.done' }, 'not-eligible')
  logSoundGate('claudeCode', undefined, 'not-eligible')
  assert.equal(sentDiag.length, count, 'non-terminal events are not logged')
})

test('diagnostic reporting swallows bridge failures (never affects the reminder itself)', async () => {
  resetAudio()
  const original = globalThis.window.electronAPI
  globalThis.window.electronAPI = { logNotifyDiagnostic: () => { throw new Error('ipc gone') } }
  try {
    assert.doesNotThrow(() => logTaskDone({ agent: 'codex', chatKey: 's', reason: 'completed', notified: false }))
    await assert.doesNotReject(() => playDoneSound({ diagnostic: soundDiagnostic('claudeCode', doneEvent) }))
    assert.equal(fakeAudio.oscillators.length, 2, 'sound still scheduled when logging throws')

    // 没有桥（纯浏览器/旧 preload）时同样静默
    globalThis.window.electronAPI = {}
    await assert.doesNotReject(() => playDoneSound({ diagnostic: soundDiagnostic('claudeCode', doneEvent) }))
    assert.equal(fakeAudio.oscillators.length, 4)
  } finally {
    globalThis.window.electronAPI = original
  }
})

test('done sound on a running audio context: one line, no resume call', async () => {
  resetAudio({ state: 'running' })

  await playDoneSound({ diagnostic: soundDiagnostic('claudeCode', doneEvent) })

  assert.equal(fakeAudio.oscillators.length, 2, 'both tones scheduled (behaviour unchanged)')
  assert.equal(sentDiag.length, 1)
  assert.equal(sentDiag[0].event, 'ui:notify-sound')
  assert.equal(sentDiag[0].gate, 'ok')
  assert.equal(sentDiag[0].ctxBefore, 'running')
  assert.equal(sentDiag[0].resumed, false)
  assert.equal('resumeMs' in sentDiag[0], false)
  assert.equal('resumeStuck' in sentDiag[0], false)
  assert.equal(sentDiag[0].ctxAfter, 'running')
  assert.equal(sentDiag[0].tones, 2)
  assert.equal(sentDiag[0].panel, 'claudeCode')
})

test('done sound on a suspended context: resume duration is recorded', async () => {
  resetAudio({
    state: 'suspended',
    resumeImpl: () => new Promise(resolve => setTimeout(() => { fakeAudio.state = 'running'; resolve() }, 40)),
  })

  await playDoneSound({ diagnostic: soundDiagnostic('codex', doneEvent) })

  assert.equal(fakeAudio.oscillators.length, 2)
  assert.equal(sentDiag.length, 1)
  assert.equal(sentDiag[0].ctxBefore, 'suspended')
  assert.equal(sentDiag[0].resumed, true)
  assert.ok(sentDiag[0].resumeMs >= 30, `resumeMs=${sentDiag[0].resumeMs}`)
  assert.equal(sentDiag[0].ctxAfter, 'running')
  assert.equal('resumeStuck' in sentDiag[0], false)
})

test('resume stuck beyond the threshold: a resumeStuck line is written without rebuilding or aborting', async () => {
  resetAudio({ state: 'suspended', resumeImpl: () => new Promise(() => {}) })
  const constructionsBefore = audioContextConstructions

  const pending = playToneSequence(
    [{ frequency: 660, duration: 0.1 }],
    { diagnostic: soundDiagnostic('claudeCode', doneEvent), resumeStuckMs: 15 },
  )
  await sleep(120)

  assert.equal(sentDiag.length, 1, 'exactly the stuck line; the final line waits for resume()')
  assert.equal(sentDiag[0].resumeStuck, true)
  assert.equal(sentDiag[0].resumed, true)
  assert.equal(sentDiag[0].ctxBefore, 'suspended')
  assert.equal('resumeMs' in sentDiag[0], false)
  assert.equal(fakeAudio.oscillators.length, 0, 'no oscillator scheduled while resume is pending')
  assert.equal(typeof pending.then, 'function', 'the original play promise is neither aborted nor replaced')
  assert.equal(audioContextConstructions, constructionsBefore, 'stuck timeout itself builds nothing')

  // 超时只记录：模块没有重建音频上下文（下一次播放仍复用同一个，未新建）
  resetAudio({ state: 'running' })
  await playToneSequence([{ frequency: 660, duration: 0.1 }])
  assert.equal(fakeAudio.oscillators.length, 1)
  assert.equal(audioContextConstructions, constructionsBefore, 'no AudioContext rebuilt after the stuck timeout')
})

test('slow resume: stuck line first, final line with the measured duration after resume returns', async () => {
  resetAudio({
    state: 'suspended',
    resumeImpl: () => new Promise(resolve => setTimeout(() => { fakeAudio.state = 'running'; resolve() }, 80)),
  })

  await playToneSequence(
    [{ frequency: 660, duration: 0.1 }],
    { diagnostic: soundDiagnostic('claudeCode', doneEvent), resumeStuckMs: 15 },
  )

  assert.equal(fakeAudio.oscillators.length, 1, 'sound still scheduled after the slow resume')
  assert.equal(sentDiag.length, 2)
  assert.equal(sentDiag[0].resumeStuck, true)
  assert.equal('resumeStuck' in sentDiag[1], false)
  assert.ok(sentDiag[1].resumeMs >= 70)
  assert.equal(sentDiag[1].ctxAfter, 'running')
})

test('resume rejection: error recorded, swallowed, and no oscillator scheduled (behaviour unchanged)', async () => {
  resetAudio({
    state: 'suspended',
    resumeImpl: async () => { const err = new Error('not allowed'); err.name = 'NotAllowedError'; throw err },
  })

  await assert.doesNotReject(() => playDoneSound({ diagnostic: soundDiagnostic('claudeCode', doneEvent) }))

  assert.equal(fakeAudio.oscillators.length, 0)
  assert.equal(sentDiag.length, 1)
  assert.equal(sentDiag[0].err, 'NotAllowedError: not allowed')
  assert.equal(sentDiag[0].resumed, true)
  assert.equal(sentDiag[0].ctxAfter, 'suspended')
  assert.equal('resumeStuck' in sentDiag[0], false)
})

test('no AudioContext available: recorded as ctx none, nothing scheduled, no throw', async () => {
  resetAudio()
  const originalCtor = globalThis.window.AudioContext
  globalThis.window.AudioContext = undefined
  try {
    await assert.doesNotReject(() => playDoneSound({ diagnostic: soundDiagnostic('claudeCode', doneEvent) }))
  } finally {
    globalThis.window.AudioContext = originalCtor
  }
  assert.equal(fakeAudio.oscillators.length, 0)
  assert.equal(sentDiag.length, 1)
  assert.equal(sentDiag[0].ctxBefore, 'none')
  assert.equal(sentDiag[0].ctxAfter, 'none')
  assert.equal(sentDiag[0].tones, 2)
})

test('tones without diagnostic (ask sound) log nothing and behave exactly as before', async () => {
  resetAudio({ state: 'suspended' })

  await playToneSequence([{ frequency: 520, duration: 0.1 }])

  assert.equal(fakeAudio.oscillators.length, 1)
  assert.equal(sentDiag.length, 0)
  await playDoneSound()
  assert.equal(sentDiag.length, 0, 'playDoneSound() without diagnostic logs nothing')
})

// ── 渲染端：完成提醒判定事实（两个 stream composable）─────────────────────

function captureDiag(extraBridge = {}) {
  sentDiag.length = 0
  const flashes = []
  globalThis.window.electronAPI = {
    flashTaskbar: () => { flashes.push(1) },
    logNotifyDiagnostic: (payload) => { sentDiag.push(payload) },
    ...extraBridge,
  }
  return flashes
}

test('Claude onAgentDone records the reminder decision and keeps its side effects unchanged', async () => {
  const { useClaudeAgentStream } = await import(
    '../packages/agent/src/components/claudeCode/composables/useClaudeAgentStream.js'
  )
  function harness({ activeProjectId, panelActive }) {
    let msgId = 0
    const tab = { id: 'chat-1', sessionId: 'sess-1', cwd: 'D:/repo', messages: [], currentAssistantId: null }
    const owner = { id: 'proj-1', chats: [tab], hasDoneNotification: false }
    let backgroundDone = 0
    const stream = useClaudeAgentStream({
      tabs: ref([tab]),
      projects: ref([owner]),
      getActiveProjectId: () => activeProjectId,
      isPanelActive: ref(panelActive),
      scrollBottom: () => {},
      saveHistory: () => {},
      nextMsgId: () => `msg-${++msgId}`,
      isWriteTool: () => false,
      isEditTool: () => false,
      isBashTool: () => false,
      isReadTool: () => false,
      inferToolFailureFromText: () => false,
      createToolMessage: (opts) => ({ id: `msg-${++msgId}`, role: 'tool', ...opts }),
      onCompactBoundary: () => {},
      onNewMessage: () => {},
      trimMessages: () => {},
      onBackgroundTaskDone: () => { backgroundDone++ },
      onPendingApproval: () => {},
    })
    return { tab, owner, stream, backgroundDoneCount: () => backgroundDone }
  }

  // 活跃项目 + 面板在前台：不提醒
  let flashes = captureDiag()
  let h = harness({ activeProjectId: 'proj-1', panelActive: true })
  h.stream.onAgentDone({ sessionId: 'sess-1', reason: 'completed' })
  assert.deepEqual(sentDiag, [{
    event: 'ui:task-done', agent: 'claudeCode', chatKey: 'sess-1', reason: 'completed',
    hasTab: true, hasOwner: true, ownerActive: true, panelActive: true, notified: false,
  }])
  assert.equal(h.owner.hasDoneNotification, false)
  assert.equal(flashes.length, 0)
  assert.equal(h.backgroundDoneCount(), 0)

  // 后台项目：提醒（任务栏闪烁 + Tab 高亮 + 回调），日志 notified = true
  flashes = captureDiag()
  h = harness({ activeProjectId: 'proj-other', panelActive: true })
  h.stream.onAgentDone({ sessionId: 'sess-1', reason: 'completed' })
  assert.equal(sentDiag.length, 1)
  assert.equal(sentDiag[0].ownerActive, false)
  assert.equal(sentDiag[0].notified, true)
  assert.equal(h.owner.hasDoneNotification, true)
  assert.equal(flashes.length, 1)
  assert.equal(h.backgroundDoneCount(), 1)

  // 活跃项目但面板不在前台：提醒
  flashes = captureDiag()
  h = harness({ activeProjectId: 'proj-1', panelActive: false })
  h.stream.onAgentDone({ sessionId: 'sess-1', reason: 'completed' })
  assert.equal(sentDiag[0].panelActive, false)
  assert.equal(sentDiag[0].notified, true)
  assert.equal(flashes.length, 1)

  // 非正常结束：不提醒
  flashes = captureDiag()
  h = harness({ activeProjectId: 'proj-other', panelActive: false })
  h.stream.onAgentDone({ sessionId: 'sess-1', reason: 'failed' })
  assert.equal(sentDiag[0].reason, 'failed')
  assert.equal(sentDiag[0].notified, false)
  assert.equal(h.owner.hasDoneNotification, false)
  assert.equal(flashes.length, 0)

  // 结束事件找不到会话：如实记录 hasTab = false
  captureDiag()
  h.stream.onAgentDone({ sessionId: 'ghost', reason: 'completed' })
  assert.deepEqual(JSON.parse(JSON.stringify(sentDiag)), [{
    event: 'ui:task-done', agent: 'claudeCode', chatKey: 'ghost', reason: 'completed',
    hasTab: false, hasOwner: false, notified: false,
  }])
})

test('Codex onAgentDone records the reminder decision and keeps its side effects unchanged', async () => {
  globalThis.requestIdleCallback = globalThis.requestIdleCallback
    || ((cb) => setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 0 }), 0))
  const { useCodexAgentStream } = await import(
    '../packages/agent/src/components/codeX/composables/useCodexAgentStream.js'
  )
  function harness({ activeProjectId, panelActive }) {
    let msgId = 0
    let backgroundDone = 0
    const tab = {
      id: 'chat-1', sessionId: 'sess-1', cwd: 'D:/repo', messages: [],
      thinking: true, _awaitingDone: true, currentAssistantId: null,
    }
    const owner = { id: 'proj-1', chats: [tab], hasDoneNotification: false }
    const stream = useCodexAgentStream({
      tabs: ref([tab]),
      projects: ref([owner]),
      getActiveProjectId: () => activeProjectId,
      isPanelActive: ref(panelActive),
      onBackgroundTaskDone: () => { backgroundDone++ },
      scrollBottom: () => {},
      saveHistory: () => {},
      nextMsgId: () => `msg-${++msgId}`,
      isWriteTool: () => false,
      isEditTool: () => false,
      isBashTool: () => false,
      isReadTool: () => false,
      inferToolFailureFromText: () => false,
      createToolMessage: (opts) => ({ id: `msg-${++msgId}`, role: 'tool', ...opts }),
      onNewMessage: () => {},
      trimMessages: () => {},
      onCompactBoundary: () => {},
    })
    return { tab, owner, stream, backgroundDoneCount: () => backgroundDone }
  }

  let flashes = captureDiag({ codexRegisterCliSessions: () => {} })
  let h = harness({ activeProjectId: 'proj-1', panelActive: true })
  h.stream.onAgentDone({ sessionId: 'sess-1', cliSessionId: 'cli-1', reason: 'completed' })
  assert.deepEqual(sentDiag, [{
    event: 'ui:task-done', agent: 'codex', chatKey: 'sess-1', reason: 'completed',
    hasTab: true, hasOwner: true, ownerActive: true, panelActive: true, notified: false,
  }])
  assert.equal(h.owner.hasDoneNotification, false)
  assert.equal(flashes.length, 0)

  flashes = captureDiag({ codexRegisterCliSessions: () => {} })
  h = harness({ activeProjectId: 'proj-other', panelActive: false })
  h.stream.onAgentDone({ sessionId: 'sess-1', cliSessionId: 'cli-1', reason: 'completed' })
  assert.equal(sentDiag.length, 1)
  assert.equal(sentDiag[0].notified, true)
  assert.equal(sentDiag[0].ownerActive, false)
  assert.equal(sentDiag[0].panelActive, false)
  assert.equal(h.owner.hasDoneNotification, true)
  assert.equal(flashes.length, 1)
  assert.equal(h.backgroundDoneCount(), 1)

  flashes = captureDiag({ codexRegisterCliSessions: () => {} })
  h = harness({ activeProjectId: 'proj-other', panelActive: false })
  h.stream.onAgentDone({ sessionId: 'sess-1', cliSessionId: 'cli-1', reason: 'aborted' })
  assert.equal(sentDiag[0].reason, 'aborted')
  assert.equal(sentDiag[0].notified, false)
  assert.equal(h.owner.hasDoneNotification, false)
  assert.equal(flashes.length, 0)

  captureDiag({ codexRegisterCliSessions: () => {} })
  h.stream.onAgentDone({ sessionId: 'ghost', reason: 'completed' })
  assert.deepEqual(JSON.parse(JSON.stringify(sentDiag)), [{
    event: 'ui:task-done', agent: 'codex', chatKey: 'ghost', reason: 'completed',
    hasTab: false, hasOwner: false, notified: false,
  }])
})

// ── 接线契约：只记录、不改判定 ───────────────────────────────────────────

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

test('wiring: channel registered, exposed by the preload bridge, and handled in main', () => {
  assert.equal(CORE_CHANNELS.NOTIFY_DIAGNOSTIC_LOG, 'notify-diagnostic-log')

  const preload = read('packages/agent/preload/index.js')
  assert.match(preload, /logNotifyDiagnostic:\s*\(payload\)\s*=>\s*ipcRenderer\.send\(CORE_CHANNELS\.NOTIFY_DIAGNOSTIC_LOG,\s*payload\)/,
    'one-way send only (no invoke, no reply awaited)')

  const agentIndex = read('packages/agent/electron/index.js')
  assert.match(agentIndex, /registerNotifyDiagnosticIpc\(targetIpcMain\)/)
})

test('wiring: both panels pass the gate result to the diagnostic without changing the gate', () => {
  // Claude：面板自己的 onAgentEvent 处理器带诊断上报。
  {
    const file = 'packages/agent/src/components/claudeCode/index.vue'
    const source = read(file)
    const handler = source.match(/window\.electronAPI\.onAgentEvent\(\(event\) => \{[\s\S]*?\n  \}\)/)
    assert.ok(handler, `${file}: onAgentEvent handler found`)
    const body = handler[0]
    assert.match(body, /const \{ shouldPlay, reason \} = shouldPlayNotificationSound\(event\)/)
    assert.match(body, /if \(shouldPlay\) playDoneSound\(\{ diagnostic: soundDiagnostic\('claudeCode', event\) \}\)/)
    assert.match(body, /else logSoundGate\('claudeCode', event, reason\)/)
    assert.equal(body.match(/shouldPlayNotificationSound\(/g).length, 1, 'gate evaluated exactly once per event')
    assert.equal(body.match(/playDoneSound\(/g).length, 1, 'sound played at most once per event')
  }
  // CodeX 已切到共用壳：壳只判定闸门并播放一次（诊断上报待公共壳补齐，记录在 C-cx 报告）。
  {
    const wrapper = read('packages/agent/src/components/codeX/index.vue')
    assert.match(wrapper, /<CliAgentPanelShell/)
    const shell = read('packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue')
    const handler = shell.match(/window\.electronAPI\.onAgentEvent\(\(event\) => \{[\s\S]*?\n  \}\)/)
    assert.ok(handler, 'shell: onAgentEvent handler found')
    const body = handler[0]
    assert.match(body, /const \{ shouldPlay \} = shouldPlayNotificationSound\(event\)/)
    assert.match(body, /if \(shouldPlay\) playDoneSound\(\)/)
    assert.equal(body.match(/shouldPlayNotificationSound\(/g).length, 1, 'gate evaluated exactly once per event')
    assert.equal(body.match(/playDoneSound\(/g).length, 1, 'sound played at most once per event')
  }
})

test('wiring: the gate itself is unchanged (eligibility rule, TTL, reason vocabulary)', async () => {
  const gate = await import('../packages/agent/src/components/agentCommon/runtime/agentNotificationGate.mjs')
  const { isSoundEligible } = await import('../packages/agent/src/components/agentCommon/runtime/agentProtocol.mjs')

  assert.equal(gate.DEDUPE_TTL_MS, 1500)
  assert.equal(isSoundEligible(doneEvent), true)
  assert.equal(isSoundEligible({ ...doneEvent, terminal: { kind: 'failed', hasAssistantOutput: true } }), false)
  assert.equal(isSoundEligible({ ...doneEvent, terminal: { kind: 'completed', hasAssistantOutput: false } }), false)

  gate._resetDedupeWindow()
  assert.deepEqual(gate.shouldPlayNotificationSound(doneEvent, { now: 1000 }), { shouldPlay: true, reason: 'ok' })
  assert.deepEqual(gate.shouldPlayNotificationSound(doneEvent, { now: 1200 }), { shouldPlay: false, reason: 'duplicate' })
  assert.deepEqual(
    gate.shouldPlayNotificationSound({ ...doneEvent, terminal: { kind: 'aborted', hasAssistantOutput: true } }, { now: 1200 }),
    { shouldPlay: false, reason: 'not-eligible' },
  )
})

test('wiring: the reminder rule itself is unchanged', async () => {
  const { shouldNotifyOnTaskDone } = await import('../packages/agent/src/components/agentCommon/utils/taskDoneNotification.mjs')
  assert.equal(shouldNotifyOnTaskDone({ ownerProjectId: '', activeProjectId: 'a', isPanelActive: false }), false)
  assert.equal(shouldNotifyOnTaskDone({ ownerProjectId: 'a', activeProjectId: 'a', isPanelActive: false }), true)
  assert.equal(shouldNotifyOnTaskDone({ ownerProjectId: 'a', activeProjectId: 'a' }), false)
  assert.equal(shouldNotifyOnTaskDone({ ownerProjectId: 'a', activeProjectId: 'b' }), true)
})
