import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')

// Ensure provider registry is initialized before orchestrator tests run.
require('../packages/agent/electron/providers')

const orchestrator = require('../packages/agent/electron/shared/orchestrator')
const settingsFacade = require('../packages/agent/electron/settingsFacade')
const providerModelGuardCjs = require('../packages/agent/shared/providerModelGuard.cjs')
const providerModelGuardMjs = await import('../packages/agent/shared/providerModelGuard.mjs')
const {
  buildAntigravityOrchestratorMcpServers,
} = require('../packages/agent/electron/antigravity/orchestratorMcp')
const {
  probeAntigravityEndpoint,
  checkAntigravityReadiness,
  clearAntigravityEndpointCache,
  LAST_GOOD_GRACE_MS,
} = require('../packages/agent/electron/antigravity/readiness')

const {
  describeOrchestratorTools,
  dispatchOrchestratorTool,
  buildOrchestratorInstructions,
  registerOrchestratorProvider,
  _internal,
} = orchestrator

function parseToolText(res) {
  return JSON.parse(res.content[0].text)
}

function makeFakeRequest(outcomes) {
  let idx = 0
  return (_target, _opts, cb) => {
    const step = outcomes[Math.min(idx, outcomes.length - 1)]
    idx += 1
    const req = Object.assign(new EventEmitter(), {
      end() {
        process.nextTick(() => {
          if (step.type === 'status') {
            const res = Object.assign(new EventEmitter(), { statusCode: step.status, resume() {} })
            cb(res)
          } else if (step.type === 'timeout') {
            req.emit('timeout')
          } else if (step.type === 'error') {
            const err = Object.assign(new Error(step.message || step.code || 'err'), step.code ? { code: step.code } : {})
            req.emit('error', err)
          }
        })
      },
      destroy(err) {
        if (err) process.nextTick(() => req.emit('error', err))
      },
    })
    return req
  }
}

// ── 1. 设置开关与门控（默认 true） ────────────────────────────────────────────

test('settingsFacade: orchestrationModelControlEnabled defaults to true and persists toggles', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-orch-mc-settings-'))
  try {
    settingsFacade._reset()
    settingsFacade.init(tmpDir)
    assert.equal(settingsFacade.getOrchestrationModelControlEnabled(), true)

    settingsFacade.setOrchestrationModelControlEnabled(false)
    assert.equal(settingsFacade.getOrchestrationModelControlEnabled(), false)
    settingsFacade.flush()

    // Reload from disk to verify persistence in MindCraft userData config.
    settingsFacade._reset()
    settingsFacade.init(tmpDir)
    assert.equal(settingsFacade.getOrchestrationModelControlEnabled(), false)

    settingsFacade.setOrchestrationModelControlEnabled(true)
    assert.equal(settingsFacade.getOrchestrationModelControlEnabled(), true)
  } finally {
    settingsFacade._reset()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('wiring contract: IPC channels, electron main, preload, and WorkspaceSettings expose model-control toggle', () => {
  const channels = require('../packages/agent/shared/ipcChannels').CORE_CHANNELS
  assert.equal(channels.GET_ORCHESTRATION_MODEL_CONTROL_ENABLED, 'get-orchestration-model-control-enabled')
  assert.equal(channels.SET_ORCHESTRATION_MODEL_CONTROL_ENABLED, 'set-orchestration-model-control-enabled')

  const mainSrc = fs.readFileSync(path.join(root, 'packages/agent/electron/index.js'), 'utf8')
  assert.match(mainSrc, /GET_ORCHESTRATION_MODEL_CONTROL_ENABLED/)
  assert.match(mainSrc, /SET_ORCHESTRATION_MODEL_CONTROL_ENABLED/)

  const preloadSrc = fs.readFileSync(path.join(root, 'packages/agent/preload/index.js'), 'utf8')
  assert.match(preloadSrc, /getOrchestrationModelControlEnabled/)
  assert.match(preloadSrc, /setOrchestrationModelControlEnabled/)

  const wsSrc = fs.readFileSync(path.join(root, 'packages/agent/src/components/agentCommon/components/WorkspaceSettings.vue'), 'utf8')
  assert.match(wsSrc, /orchestration-model-control-toggle/)
  assert.match(wsSrc, /:disabled="!orchestrationEnabled"/)
  assert.match(wsSrc, /getOrchestrationModelControlEnabled/)
  assert.match(wsSrc, /setOrchestrationModelControlEnabled/)
})

test('schema & instructions gating: toggle controls model/effort exposure and readonly always strips write capabilities', () => {
  try {
    _internal.setModelControlEnabledGetterForTest(() => true)
    const onTools = describeOrchestratorTools(true)
    const sendOn = onTools.find((t) => t.name === 'orchestrate_send')
    assert.ok(sendOn.inputSchema.properties.model, 'model should be exposed when enabled')
    assert.ok(sendOn.inputSchema.properties.effort, 'effort should be exposed when enabled')
    assert.equal(sendOn.inputSchema.required.includes('model'), false)
    assert.equal(sendOn.inputSchema.required.includes('effort'), false)
    assert.match(buildOrchestratorInstructions({ allowWrite: true }), /modelControl/)

    _internal.setModelControlEnabledGetterForTest(() => false)
    const offTools = describeOrchestratorTools(true)
    const sendOff = offTools.find((t) => t.name === 'orchestrate_send')
    assert.equal('model' in sendOff.inputSchema.properties, false, 'model must be hidden when disabled (no stale cache)')
    assert.equal('effort' in sendOff.inputSchema.properties, false, 'effort must be hidden when disabled (no stale cache)')
    assert.doesNotMatch(buildOrchestratorInstructions({ allowWrite: true }), /modelControl/)

    // Readonly worker: never gets orchestrate_send regardless of toggle state
    _internal.setModelControlEnabledGetterForTest(() => true)
    const readonlyTools = describeOrchestratorTools(false)
    assert.deepEqual(readonlyTools.map((t) => t.name), ['orchestrate_list_sessions', 'orchestrate_status'])
    assert.doesNotMatch(buildOrchestratorInstructions({ allowWrite: false }), /modelControl/)
  } finally {
    _internal.setModelControlEnabledGetterForTest(null)
  }
})

// ── 2. AGY Lazy MCP 缓存指纹联动 ─────────────────────────────────────────────

test('AGY orchestratorMcp: ORCH_CTX includes modelControl flag and toggles fingerprint cleanly', () => {
  const bridge = { port: 43210, token: 'tok' }
  const [onServer] = buildAntigravityOrchestratorMcpServers({
    bridge,
    cwd: 'D:/proj',
    chatKey: 'antigravity-session-1',
    orchestration: null,
    orchestrationModelControlEnabled: true,
  })
  const [offServer] = buildAntigravityOrchestratorMcpServers({
    bridge,
    cwd: 'D:/proj',
    chatKey: 'antigravity-session-1',
    orchestration: null,
    orchestrationModelControlEnabled: false,
  })
  const [workerServer] = buildAntigravityOrchestratorMcpServers({
    bridge,
    cwd: 'D:/proj',
    chatKey: 'antigravity-session-2',
    orchestration: { by: 'commander-1', target: {} },
    orchestrationModelControlEnabled: true,
  })

  const onCtx = JSON.parse(onServer.env.find((e) => e.name === 'ORCH_CTX').value)
  const offCtx = JSON.parse(offServer.env.find((e) => e.name === 'ORCH_CTX').value)
  const workerCtx = JSON.parse(workerServer.env.find((e) => e.name === 'ORCH_CTX').value)

  assert.equal(onCtx.modelControl, true)
  assert.equal(offCtx.modelControl, false)
  assert.notEqual(JSON.stringify(onServer.env), JSON.stringify(offServer.env), 'env must differ so ACP transport fingerprint refreshes')
  assert.equal(workerCtx.allowWrite, false)
  assert.equal(workerCtx.modelControl, false)
})

// ── 3. 编排核心：目录、匹配、跨 Provider、夹紧、缓存滞后兜底、并发边界 ───────────

test('orchestrator core: list/status enrichment, model matching, tier aliases, effort clamping, cross-provider, and stale-cache fallback', async () => {
  const claudeSent = []
  const codexSent = []
  const agySent = []
  const wbSent = []
  const runtimeStates = new Map()
  const sessionPrefs = new Map([
    ['session-claude-a', { model: 'claude-sonnet-4-6', effort: 'medium' }],
    ['codex-session-b', { model: 'gpt-5.6-terra', effort: 'high' }],
    ['antigravity-session-c', { model: 'claude-sonnet-5-5', effort: 'high' }],
    ['codebuddy-session-d', { model: 'deepseek-v3', effort: '' }],
  ])

  const makeMockDep = (provider, sessions, sentBucket, catalog, extra = {}) => ({
    listProjectSessions: async () => sessions,
    runProgrammaticQuery: async (payload) => {
      sentBucket.push(payload)
      return provider === 'claude' ? 0 : (provider === 'codex' ? { ok: true } : { accepted: true, runId: 'r1' })
    },
    getRuntimeState: (chatKey) => runtimeStates.get(chatKey) || null,
    claimSession: async () => ({ ok: true }),
    log: () => {},
    getModelCatalog: async () => catalog,
    getSessionPreference: async (chatKey) => sessionPrefs.get(chatKey) || null,
    ...extra,
  })

  registerOrchestratorProvider('claude', makeMockDep('claude', [
    { chatKey: 'session-claude-a', title: 'ClaudeWorker', cliSessionId: 'c-1', filePath: '/c1.jsonl', resumeAllowed: true },
  ], claudeSent, {
    defaultModel: 'claude-sonnet-4-6',
    models: [
      { id: 'claude-haiku-4-5', efforts: ['low', 'medium'] },
      { id: 'claude-sonnet-4-6', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { id: 'claude-opus-4-6', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { id: 'brand-new-claude-7' },
    ],
    tierModels: { haiku: 'claude-haiku-4-5', sonnet: 'claude-sonnet-4-6', opus: 'claude-opus-4-6' },
  }, {
    peekRunRouting: () => ({ action: 'stream-input' }),
  }))

  registerOrchestratorProvider('codex', makeMockDep('codex', [
    { chatKey: 'codex-session-b', title: 'CodexWorker', cliSessionId: 'x-1', filePath: '/x1.jsonl', resumeAllowed: true },
  ], codexSent, {
    defaultModel: 'gpt-5.6-terra',
    models: ['gpt-5.6-terra', 'gpt-5.6-mini', 'gpt-6-custom'],
    efforts: ['minimal', 'low', 'medium', 'high', 'xhigh'],
  }))

  registerOrchestratorProvider('antigravity', makeMockDep('antigravity', [
    { chatKey: 'antigravity-session-c', title: 'AgyWorker', cliSessionId: 'a-1', filePath: '/a1.jsonl', resumeAllowed: true },
  ], agySent, {
    defaultModel: 'gemini-4-carbon',
    models: [
      { id: 'gemini-4-carbon', efforts: ['low', 'high'] },
      { id: 'gemini-3.1-flash-lite', efforts: ['minimal', 'low', 'medium', 'high'] },
      { id: 'claude-sonnet-5-5', efforts: ['low', 'medium', 'high'] },
    ],
  }))

  registerOrchestratorProvider('codebuddy', makeMockDep('codebuddy', [
    { chatKey: 'codebuddy-session-d', title: 'WbWorker', cliSessionId: 'w-1', filePath: '/w1.jsonl', resumeAllowed: true },
  ], wbSent, {
    defaultModel: 'deepseek-v3',
    models: ['deepseek-v3', 'qwen-turbo'],
    efforts: [], // Chat channel: effort unsupported
  }))

  const ctx = { cwd: '/repo', provider: 'claude', commander: { provider: 'claude', chatKey: 'session-commander' }, allowWrite: true }

  try {
    _internal.clearOrchestratedTargetsForTest()
    _internal.clearDispatchQueuesForTest()
    _internal.setModelControlEnabledGetterForTest(() => true)

    // 3.1 list_sessions exposes modelControl + session preference when enabled and writable
    const listRes = parseToolText(await dispatchOrchestratorTool('orchestrate_list_sessions', {}, ctx))
    assert.equal(listRes.modelControl.defaultModel, 'claude-sonnet-4-6')
    assert.equal(listRes.modelControl.models.length, 4)
    assert.equal(listRes.sessions[0].model, 'claude-sonnet-4-6')
    assert.equal(listRes.sessions[0].effort, 'medium')

    // Readonly worker does NOT receive modelControl in list_sessions
    const roList = parseToolText(await dispatchOrchestratorTool('orchestrate_list_sessions', {}, { ...ctx, allowWrite: false }))
    assert.equal('modelControl' in roList, false)

    // status exposes persisted model/effort even when idle
    const statusRes = parseToolText(await dispatchOrchestratorTool('orchestrate_status', { session: 'ClaudeWorker' }, ctx))
    assert.equal(statusRes.sessions[0].model, 'claude-sonnet-4-6')
    assert.equal(statusRes.sessions[0].effort, 'medium')

    // 3.2 Claude tier alias + effort clamping (haiku only supports low/medium, max -> medium)
    const tierSend = parseToolText(await dispatchOrchestratorTool('orchestrate_send', {
      session: 'ClaudeWorker',
      prompt: 'quick lint',
      model: 'haiku',
      effort: 'max',
    }, ctx))
    assert.equal(tierSend.sent, true)
    assert.equal(tierSend.applied.model, 'claude-haiku-4-5')
    assert.equal(tierSend.applied.effort, 'medium')
    assert.match(tierSend.applied.note, /自动夹紧/)
    assert.equal(claudeSent.at(-1).model, 'claude-haiku-4-5')
    assert.equal(claudeSent.at(-1).effort, 'medium')
    assert.equal(claudeSent.at(-1).modelTier, 'haiku')

    // Unconfigured Claude tier alias (fable) -> error with candidates
    const badTier = await dispatchOrchestratorTool('orchestrate_send', {
      session: 'ClaudeWorker',
      prompt: 'hi',
      model: 'fable',
    }, ctx)
    assert.equal(badTier.isError, true)
    const badTierData = parseToolText(badTier)
    assert.ok(Array.isArray(badTierData.candidates) && badTierData.candidates.includes('claude-sonnet-4-6'))

    // Unknown new model on active channel (brand-new-claude-7, no effort table) -> forward-compatible passthrough
    const newModelSend = parseToolText(await dispatchOrchestratorTool('orchestrate_send', {
      session: 'ClaudeWorker',
      prompt: 'try new model',
      model: 'BRAND-NEW-CLAUDE-7',
      effort: 'xhigh',
    }, ctx))
    assert.equal(newModelSend.applied.model, 'brand-new-claude-7')
    assert.equal(newModelSend.applied.effort, 'xhigh')
    assert.equal(claudeSent.at(-1).model, 'brand-new-claude-7')

    // Ambiguous substring ('4-6' matches sonnet-4-6 and opus-4-6) -> rejected with candidates
    const ambigRes = await dispatchOrchestratorTool('orchestrate_send', {
      session: 'ClaudeWorker',
      prompt: 'ambig',
      model: '4-6',
    }, ctx)
    assert.equal(ambigRes.isError, true)
    assert.deepEqual(parseToolText(ambigRes).candidates, ['claude-sonnet-4-6', 'claude-opus-4-6'])

    // Model not in channel -> rejected with candidates
    const missingRes = await dispatchOrchestratorTool('orchestrate_send', {
      session: 'ClaudeWorker',
      prompt: 'unknown',
      model: 'nonexistent-model',
    }, ctx)
    assert.equal(missingRes.isError, true)
    assert.equal(parseToolText(missingRes).candidates.length, 4)

    // Invalid effort string -> rejected with legal vocabulary
    const badEffortRes = await dispatchOrchestratorTool('orchestrate_send', {
      session: 'ClaudeWorker',
      prompt: 'bad effort',
      effort: 'turbo',
    }, ctx)
    assert.equal(badEffortRes.isError, true)
    assert.ok(parseToolText(badEffortRes).supportedEfforts.includes('high'))

    // 3.3 Cross-provider match: commander is claude, target 'CodexWorker' lives in codex
    // Model validation runs against codex catalog, passes reasoningEffort, and clamps ultra -> xhigh
    const crossSend = parseToolText(await dispatchOrchestratorTool('orchestrate_send', {
      session: 'CodexWorker',
      prompt: 'run tests',
      model: 'mini', // unique short name in codex
      effort: 'ultra',
    }, ctx))
    assert.equal(crossSend.provider, 'codex')
    assert.equal(crossSend.applied.model, 'gpt-5.6-mini')
    assert.equal(crossSend.applied.effort, 'xhigh')
    assert.equal(codexSent.at(-1).model, 'gpt-5.6-mini')
    assert.equal(codexSent.at(-1).reasoningEffort, 'xhigh')

    // 3.4 AGY tie-break clamping (medium with [low, high] -> ties go higher -> high) & bridged Claude 3-tier clamp
    const agyTie = parseToolText(await dispatchOrchestratorTool('orchestrate_send', {
      session: 'AgyWorker',
      prompt: 'tie break',
      provider: 'antigravity',
      model: 'carbon',
      effort: 'medium',
    }, ctx))
    assert.equal(agyTie.applied.model, 'gemini-4-carbon')
    assert.equal(agyTie.applied.effort, 'high')
    assert.equal(agySent.at(-1).thoughtLevel, 'high')

    const agyBridged = parseToolText(await dispatchOrchestratorTool('orchestrate_send', {
      session: 'AgyWorker',
      prompt: 'bridged claude',
      provider: 'antigravity',
      effort: 'max', // no model passed -> uses sessionPref claude-sonnet-5-5 ([low,medium,high])
    }, ctx))
    assert.equal(agyBridged.applied.effort, 'high')
    assert.equal(agySent.at(-1).thoughtLevel, 'high')

    // 3.5 WorkBuddy unsupported effort (efforts: []) -> ignores effort and still dispatches!
    const wbRes = parseToolText(await dispatchOrchestratorTool('orchestrate_send', {
      session: 'WbWorker',
      prompt: 'format docs',
      provider: 'codebuddy',
      model: 'qwen',
      effort: 'high',
    }, ctx))
    assert.equal(wbRes.sent, true)
    assert.equal(wbRes.applied.model, 'qwen-turbo')
    assert.equal(wbRes.applied.effort, null)
    assert.match(wbRes.applied.note, /忽略/)
    assert.equal(wbSent.at(-1).model, 'qwen-turbo')
    assert.equal(wbSent.at(-1).effort, undefined)

    // 3.6 Stale-cache fallback: when toggle is turned OFF, passing model/effort is ignored with note
    _internal.setModelControlEnabledGetterForTest(() => false)
    const listOff = parseToolText(await dispatchOrchestratorTool('orchestrate_list_sessions', {}, ctx))
    assert.equal('modelControl' in listOff, false)

    const beforeCount = claudeSent.length
    const ignoredSend = parseToolText(await dispatchOrchestratorTool('orchestrate_send', {
      session: 'ClaudeWorker',
      prompt: 'still works',
      model: 'opus',
      effort: 'max',
    }, ctx))
    assert.equal(ignoredSend.sent, true)
    assert.match(ignoredSend.note, /已关闭/)
    assert.equal(claudeSent.length, beforeCount + 1)
    assert.equal(claudeSent.at(-1).model, undefined)
    assert.equal(claudeSent.at(-1).effort, undefined)

    // 3.7 Concurrency boundaries (busy target): reject / interrupt / queue + drainDispatchQueue
    _internal.setModelControlEnabledGetterForTest(() => true)
    runtimeStates.set('session-claude-a', { running: true, runId: 'run-busy', resultReceived: false, model: 'claude-sonnet-4-6', effort: 'medium' })

    // reject: busy error, nothing sent
    const rejectBefore = claudeSent.length
    const busyReject = await dispatchOrchestratorTool('orchestrate_send', {
      session: 'ClaudeWorker',
      prompt: 'blocked',
      model: 'opus',
      when_busy: 'reject',
    }, ctx)
    assert.equal(busyReject.isError, true)
    assert.equal(claudeSent.length, rejectBefore)

    // interrupt with different model -> refused with hint to use queue
    const busyInterruptDiff = await dispatchOrchestratorTool('orchestrate_send', {
      session: 'ClaudeWorker',
      prompt: 'switch mid-turn',
      model: 'opus',
      when_busy: 'interrupt',
    }, ctx)
    assert.equal(busyInterruptDiff.isError, true)
    assert.match(parseToolText(busyInterruptDiff).error, /interrupt/)
    assert.match(parseToolText(busyInterruptDiff).hint, /queue/)

    // interrupt with same model/effort -> allowed without sending override
    const busyInterruptSame = parseToolText(await dispatchOrchestratorTool('orchestrate_send', {
      session: 'ClaudeWorker',
      prompt: 'add detail',
      model: 'claude-sonnet-4-6',
      effort: 'medium',
      when_busy: 'interrupt',
    }, ctx))
    assert.equal(busyInterruptSame.interrupted, true)
    assert.equal(claudeSent.at(-1).model, undefined, 'stream-input interrupt must not pass model override')

    // queue with invalid model -> rejected BEFORE enqueueing
    const badQueue = await dispatchOrchestratorTool('orchestrate_send', {
      session: 'ClaudeWorker',
      prompt: 'bad queued',
      model: 'does-not-exist',
      when_busy: 'queue',
    }, ctx)
    assert.equal(badQueue.isError, true)
    assert.equal(_internal.getDispatchQueuesForTest().get('session-claude-a'), undefined)

    // queue with valid model + effort -> enqueued, then drained on turn done
    const okQueue = parseToolText(await dispatchOrchestratorTool('orchestrate_send', {
      session: 'ClaudeWorker',
      prompt: 'retry stronger',
      model: 'opus',
      effort: 'max',
      when_busy: 'queue',
    }, ctx))
    assert.equal(okQueue.queued, true)
    assert.equal(okQueue.applied.model, 'claude-opus-4-6')
    assert.equal(okQueue.applied.effort, 'max')

    // Target finishes -> drainDispatchQueue dispatches with opus + max
    runtimeStates.delete('session-claude-a')
    await _internal.drainDispatchQueue('session-claude-a')
    assert.equal(claudeSent.at(-1).prompt, 'retry stronger')
    assert.equal(claudeSent.at(-1).model, 'claude-opus-4-6')
    assert.equal(claudeSent.at(-1).effort, 'max')
    assert.equal(claudeSent.at(-1).modelTier, 'opus')

    // Create path with model + effort
    const createdSend = parseToolText(await dispatchOrchestratorTool('orchestrate_send', {
      session: 'PackagerBot',
      prompt: 'build beta',
      create: true,
      model: 'haiku',
      effort: 'low',
    }, ctx))
    assert.equal(createdSend.created, true)
    assert.equal(createdSend.applied.model, 'claude-haiku-4-5')
    assert.equal(createdSend.applied.effort, 'low')
    assert.equal(claudeSent.at(-1).model, 'claude-haiku-4-5')
    assert.equal(claudeSent.at(-1).effort, 'low')
  } finally {
    _internal.setModelControlEnabledGetterForTest(null)
    _internal.clearOrchestratedTargetsForTest()
    _internal.clearDispatchQueuesForTest()
  }
})

// ── 4. Codex providerModelGuard: active.models 纳入白名单 ────────────────────

test('Codex providerModelGuard (.cjs & .mjs): declared active.models are preserved without remapping', () => {
  const cjsText = fs.readFileSync(path.join(root, 'packages/agent/shared/providerModelGuard.cjs'), 'utf8').replace(/\r\n/g, '\n')
  const mjsText = fs.readFileSync(path.join(root, 'packages/agent/shared/providerModelGuard.mjs'), 'utf8').replace(/\r\n/g, '\n')
  assert.equal(mjsText, cjsText.replace('module.exports = {', 'export {'))

  for (const mod of [providerModelGuardCjs, providerModelGuardMjs]) {
    const known = mod.buildCodexActiveModelSet({
      activeModel: 'gpt-5.6-terra',
      activeModels: ['gpt-5.6-terra', 'gpt-6-mini', { id: 'o4-pro' }],
      alternativeModels: ['gpt-5.6-sol'],
    })
    assert.ok(known.includes('gpt-6-mini'))
    assert.ok(known.includes('o4-pro'))

    assert.deepEqual(
      mod.resolveCodexSessionModel({
        requestedModel: 'gpt-6-mini',
        activeModel: 'gpt-5.6-terra',
        activeModels: ['gpt-5.6-terra', 'gpt-6-mini'],
        alternativeModels: [],
      }),
      { model: 'gpt-6-mini', remapped: false },
    )
    assert.deepEqual(
      mod.resolveCodexSessionModel({
        requestedModel: 'stale-other-channel-model',
        activeModel: 'gpt-5.6-terra',
        activeModels: ['gpt-5.6-terra', 'gpt-6-mini'],
        alternativeModels: [],
      }),
      { model: 'gpt-5.6-terra', remapped: true, previousModel: 'stale-other-channel-model' },
    )
  }
})

// ── 5. AGY readiness 瞬时重试与 5 分钟最近成功优雅降级 ──────────────────────────

test('AGY readiness: retries once on transient timeout/5xx and degrades from recent last-good within 5 minutes', async () => {
  clearAntigravityEndpointCache()
  let now = 1_000_000

  // 1) Transient 502 then 200 -> succeeds via single retry
  let calls = 0
  const retryReq = makeFakeRequest([{ type: 'status', status: 502 }, { type: 'status', status: 200 }])
  const r1 = await probeAntigravityEndpoint('https://relay.example.test/antigravity', {
    retryDelayMs: 5,
    nowImpl: () => now,
    requestImpl: (...args) => { calls += 1; return retryReq(...args) },
  })
  assert.equal(r1.ok, true)
  assert.equal(calls, 2)

  // 2) Within 5 minutes of last good: both probes time out -> degradedFromLastGood
  now += LAST_GOOD_GRACE_MS - 1000
  let timeoutCalls = 0
  const timeoutReq = makeFakeRequest([{ type: 'timeout' }, { type: 'timeout' }])
  const r2 = await probeAntigravityEndpoint('https://relay.example.test/antigravity', {
    retryDelayMs: 5,
    nowImpl: () => now,
    requestImpl: (...args) => { timeoutCalls += 1; return timeoutReq(...args) },
  })
  assert.equal(r2.ok, true)
  assert.equal(r2.reachable, true)
  assert.equal(r2.degradedFromLastGood, true)
  assert.equal(timeoutCalls, 2)

  // 3) Beyond 5 minutes grace window -> fails normally (endpoint_unavailable)
  now += 2000
  const r3 = await probeAntigravityEndpoint('https://relay.example.test/antigravity', {
    retryDelayMs: 5,
    nowImpl: () => now,
    requestImpl: makeFakeRequest([{ type: 'status', status: 503 }, { type: 'status', status: 503 }]),
  })
  assert.equal(r3.ok, false)

  // 4) Never-succeeded dead endpoint -> no grace fallback
  const r4 = await checkAntigravityReadiness({
    apiKey: 'dummy-key',
    baseUrl: 'https://never-good.example.test',
    probeEndpoint: (url) => probeAntigravityEndpoint(url, {
      retryDelayMs: 5,
      nowImpl: () => now,
      requestImpl: makeFakeRequest([{ type: 'timeout' }, { type: 'timeout' }]),
    }),
  })
  assert.equal(r4.ready, false)
  assert.equal(r4.reason, 'endpoint_unavailable')

  // 5) ENOTFOUND (DNS failure) -> no retry and no last-good degradation
  let dnsCalls = 0
  const dnsReq = makeFakeRequest([{ type: 'error', code: 'ENOTFOUND' }])
  // First seed last-good to prove ENOTFOUND still does not degrade
  await probeAntigravityEndpoint('https://dns-fail.example.test', {
    retryDelayMs: 5,
    nowImpl: () => now,
    requestImpl: makeFakeRequest([{ type: 'status', status: 200 }]),
  })
  const r5 = await probeAntigravityEndpoint('https://dns-fail.example.test', {
    retryDelayMs: 5,
    nowImpl: () => now,
    requestImpl: (...args) => { dnsCalls += 1; return dnsReq(...args) },
  })
  assert.equal(r5.ok, false)
  assert.equal(r5.error, 'ENOTFOUND')
  assert.equal(dnsCalls, 1, 'ENOTFOUND should not retry')

  // 6) clearAntigravityEndpointCache clears cached grace entry
  clearAntigravityEndpointCache()
  const r6 = await probeAntigravityEndpoint('https://dns-fail.example.test', {
    retryDelayMs: 5,
    nowImpl: () => now,
    requestImpl: makeFakeRequest([{ type: 'timeout' }, { type: 'timeout' }]),
  })
  assert.equal(r6.ok, false)
})

// ── 6. Phase 2：四家 Provider 接线、AGY 行为实测、渲染端 Shell 同步与词条 ────

test('Phase 2 wiring contracts: all four providers register getModelCatalog/getSessionPreference and forward ensure model/effort', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')

  const claude = read('packages/agent/electron/claudeAgent.js')
  assert.match(claude, /getModelCatalog:\s*getClaudeOrchestrationModelCatalog/)
  assert.match(claude, /getSessionPreference:\s*getClaudeOrchestrationSessionPreference/)
  assert.match(claude, /CLAUDE_CHANNELS\.ORCHESTRATE_ENSURE_SESSION[\s\S]{0,420}payload\.model[\s\S]{0,200}payload\.effort[\s\S]{0,200}payload\.modelTier/)

  const codex = read('packages/agent/electron/codexAgent.js')
  assert.match(codex, /getModelCatalog:\s*getCodexOrchestrationModelCatalog/)
  assert.match(codex, /getSessionPreference:\s*getCodexOrchestrationSessionPreference/)
  assert.match(codex, /activeModels:\s*modelSlots\?\.models \|\| \[\]/)
  assert.match(codex, /persistedRuntime\?\.model/)
  assert.match(codex, /persistedRuntime\?\.reasoningEffort/)
  assert.match(codex, /CODEX_CHANNELS\.ORCHESTRATE_ENSURE_SESSION[\s\S]{0,420}payload\.model[\s\S]{0,200}ensuredEffort/)

  const agy = read('packages/agent/electron/antigravityAgent.js')
  assert.match(agy, /clearAntigravityEndpointCache\(\)/)
  assert.match(agy, /getModelCatalog:\s*getOrchestrationModelCatalog/)
  assert.match(agy, /getSessionPreference:\s*getOrchestrationSessionPreference/)
  assert.match(agy, /ANTIGRAVITY_CHANNELS\.ORCHESTRATE_ENSURE_SESSION[\s\S]{0,420}payload\.model[\s\S]{0,200}ensuredEffort/)
  assert.match(agy, /persistSessionSelectionToDb/)
  assert.match(agy, /readPersistedSessionSelection/)

  const wb = read('packages/agent/electron/codebuddyAgent.js')
  assert.match(wb, /getModelCatalog:\s*getCodebuddyOrchestrationModelCatalog/)
  assert.match(wb, /getSessionPreference:\s*getCodebuddyOrchestrationSessionPreference/)
  assert.match(wb, /readCodebuddyPersistedSessionRuntime/)
  assert.match(wb, /persistCodebuddySessionRuntime/)
  assert.match(wb, /CODEBUDDY_CHANNELS\.ORCHESTRATE_ENSURE_SESSION[\s\S]{0,420}payload\.model[\s\S]{0,200}payload\.effort/)
})

test('Phase 2 AGY getModelCatalog: zero ACP spawn, clean bridged Claude names without carrier leak, and account dynamic mode', async () => {
  const { createAntigravityAgent } = require(path.join(root, 'packages/agent/electron/antigravityAgent.js'))
  let acpSpawnCalls = 0
  const fakeManager = {
    transports: new Map(),
    acquire() { acpSpawnCalls += 1; throw new Error('must not spawn ACP in getModelCatalog') },
    get() { return null },
    close: async () => {},
    closeAll: async () => {},
    unblockConfiguration() {},
  }

  // 1) API Key mode with bridged Claude suffix & carrier model -> clean base names, 3-tier efforts, never leaks gemini-4-carbon
  const apiKeyAgent = createAntigravityAgent({
    manager: fakeManager,
    runtimeConfig: {
      readPublicConfig: async () => ({
        authMode: 'apiKey',
        model: 'claude-sonnet-5-5-high',
        modelOptions: ['claude-sonnet-5-5-high', 'claude-opus-5-5', 'gemini-4-carbon', 'gemini-3.1-pro'],
      }),
    },
  })
  const apiCatalog = await apiKeyAgent.orchestrationDeps.getModelCatalog()
  assert.equal(acpSpawnCalls, 0)
  assert.equal(apiCatalog.defaultModel, 'claude-sonnet-5-5')
  assert.deepEqual(apiCatalog.models.map(m => m.id), ['claude-sonnet-5-5', 'claude-opus-5-5', 'gemini-3.1-pro'])
  assert.deepEqual(apiCatalog.models[0].efforts, ['low', 'medium', 'high'])
  assert.deepEqual(apiCatalog.models[1].efforts, ['low', 'medium', 'high'])
  assert.equal(apiCatalog.models.some(m => m.id === 'gemini-4-carbon'), false)

  // 2) Account mode -> dynamic: true, zero ACP spawn, optionally reuses already-live transport capabilities
  fakeManager.transports.set('existing-live', {
    getCapabilities: () => ({
      models: { currentModelId: 'gemini-3.5-pro', availableModels: [{ modelId: 'gemini-3.5-pro' }, { modelId: 'gemini-3.5-flash' }] },
      configOptions: [
        { id: 'model', currentValue: 'gemini-3.5-pro', options: [{ value: 'gemini-3.5-pro' }, { value: 'gemini-3.5-flash' }] },
        { id: 'thought_level', currentValue: 'high', options: [{ value: 'low' }, { value: 'high' }] },
      ],
    }),
  })
  const accountAgent = createAntigravityAgent({
    manager: fakeManager,
    runtimeConfig: {
      readPublicConfig: async () => ({
        authMode: 'account',
        model: 'gemini-3.5-pro',
        modelOptions: [],
      }),
    },
  })
  const accountCatalog = await accountAgent.orchestrationDeps.getModelCatalog()
  assert.equal(acpSpawnCalls, 0)
  assert.equal(accountCatalog.dynamic, true)
  assert.deepEqual(accountCatalog.models.map(m => m.id), ['gemini-3.5-pro', 'gemini-3.5-flash'])
  assert.deepEqual(accountCatalog.models[0].efforts, ['low', 'high'])
})

test('Phase 2 CliAgentPanelShell onOrchestrateEnsureSession: syncs model/effort/modelTier & explicit flags without touching metrics', async () => {
  const shellSrc = fs.readFileSync(
    path.join(root, 'packages/agent/src/components/agentCommon/components/CliAgentPanelShell.vue'),
    'utf8',
  ).replace(/\r\n/g, '\n')
  const start = shellSrc.indexOf('async function onOrchestrateEnsureSession(data) {')
  assert.ok(start >= 0, 'onOrchestrateEnsureSession must exist in CliAgentPanelShell.vue')
  const end = shellSrc.indexOf('\n// 运行态对账', start)
  assert.ok(end > start)
  const fnSource = shellSrc.slice(start, end)

  const existingMetrics = { inputTokens: 123, outputTokens: 45, durationMs: 900, costUsd: 0.01 }
  const project = {
    id: 'proj-1',
    cwd: 'D:/work/demo',
    chats: [
      {
        id: 'chat-session-existing',
        sessionId: 'session-existing',
        cliSessionId: 'cli-1',
        filePath: 'D:/t.jsonl',
        name: 'WorkerA',
        model: 'old-model',
        effort: 'low',
        _modelExplicit: false,
        _effortExplicit: false,
        metrics: existingMetrics,
      },
    ],
  }
  const savedCalls = []
  const switched = []
  const runEnsure = new Function(
    'ensureCliAgentProjectForOrchestration',
    'findProjectByCwd',
    'createOrchestratedProject',
    'saveHistory',
    'ensureSessionMessagesLoaded',
    'reconcileActiveRuns',
    'buildChatFromSessionSummary',
    'switchChat',
    'debugLog',
    'scheduleOrchActivityProbe',
    `${fnSource}\nreturn onOrchestrateEnsureSession;`,
  )(
    () => ({ project, created: false }),
    () => project,
    () => project,
    (opts) => savedCalls.push(opts),
    () => Promise.resolve(),
    () => Promise.resolve(),
    (summary) => ({
      id: `chat-${summary.chatKey}`,
      sessionId: summary.chatKey,
      name: summary.title || 'New Chat',
      model: null,
      effort: null,
      _modelExplicit: false,
      _effortExplicit: false,
      metrics: null,
    }),
    (id) => switched.push(id),
    () => {},
    () => {},
  )

  // 1) Existing chat: updates model, effort, modelTier, sets _modelExplicit/_effortExplicit, preserves metrics untouched
  await runEnsure({
    cwd: 'D:/work/demo',
    chatKey: 'session-existing',
    model: 'claude-opus-4-6',
    effort: 'max',
    modelTier: 'opus',
  })
  const existing = project.chats[0]
  assert.equal(existing.model, 'claude-opus-4-6')
  assert.equal(existing.effort, 'max')
  assert.equal(existing.modelTier, 'opus')
  assert.equal(existing._modelExplicit, true)
  assert.equal(existing._effortExplicit, true)
  assert.deepEqual(existing.metrics, { inputTokens: 123, outputTokens: 45, durationMs: 900, costUsd: 0.01 })
  assert.equal(savedCalls.length, 1)

  // 2) Newly materialized chat: gets model, effort, modelTier, explicit flags, metrics remains null
  await runEnsure({
    cwd: 'D:/work/demo',
    chatKey: 'session-new-orch',
    title: 'PackagerBot',
    model: 'claude-haiku-4-5',
    effort: 'low',
    modelTier: 'haiku',
  })
  const createdChat = project.chats.find(c => c.sessionId === 'session-new-orch')
  assert.ok(createdChat)
  assert.equal(createdChat.model, 'claude-haiku-4-5')
  assert.equal(createdChat.effort, 'low')
  assert.equal(createdChat.modelTier, 'haiku')
  assert.equal(createdChat._modelExplicit, true)
  assert.equal(createdChat._effortExplicit, true)
  assert.equal(createdChat.metrics, null)
})

test('Phase 2 locales: zh-CN and en both define settings.orchestrationModelControl and Desc', () => {
  for (const locale of ['zh-CN', 'en']) {
    const json = JSON.parse(fs.readFileSync(path.join(root, 'src', 'locales', `${locale}.json`), 'utf8'))
    assert.ok(String(json?.settings?.orchestrationModelControl || '').trim().length > 0, `${locale} missing settings.orchestrationModelControl`)
    assert.ok(String(json?.settings?.orchestrationModelControlDesc || '').trim().length > 0, `${locale} missing settings.orchestrationModelControlDesc`)
  }
})
