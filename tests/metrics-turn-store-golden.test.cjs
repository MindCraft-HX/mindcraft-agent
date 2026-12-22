'use strict'

/**
 * TurnStore 的 golden（阶段 3，K.3.1 末段；docs/codehub/migration-plan.md 附录 K.1.6、K.3.1）。
 *
 * K.1.6：turnStore.js 有自己的用例，但“同一串样本经 TurnStore 得到的快照”此前没有 golden。这里补上，并核对
 * K.3.1 写明的对应关系：同一串样本经 applySample 后的 getCurrentSnapshot，与同一串样本推出的载荷逐字段对应——
 * 载荷就是快照去掉 provider、chatKey、providerSessionId、turnId、contextSource、contextAuthority、contextSampleAt、
 * sources、updatedAt、finalizedAt，phase 换名 thinking（外加调用方给的 sessionId 与 model）。
 *
 * 样本取 E.3 的数值样本（tests/fixtures/claude/usage-samples.json、tests/fixtures/codex/token-count-samples.json），
 * 经各家的翻译函数变成样本，再按主进程 emitClaudeMetricsViaStore / emitCodexMetricsViaStore 转交 TurnStore 的
 * 写法投喂（转交哪些字段由源码锚点用例盯着）。快照里与本次运行时刻或回合 id 相关的字段不进 golden。
 *
 * 有意重录：UPDATE_METRICS_BASELINE=1 node --test tests/metrics-turn-store-golden.test.cjs
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

// 隔离：Claude 的翻译层会用 os.homedir() 读取真实的 ~/.claude/settings.json。
const SANDBOX_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-turn-store-golden-'))
process.env.HOME = SANDBOX_HOME
process.env.USERPROFILE = SANDBOX_HOME
process.on('exit', () => {
  try { fs.rmSync(SANDBOX_HOME, { recursive: true, force: true }) } catch { /* best-effort */ }
})

const ROOT = path.resolve(__dirname, '..')
const BASELINE = path.join(ROOT, 'tests', 'baseline', 'metrics')
const FIXTURES = path.join(ROOT, 'tests', 'fixtures')
const UPDATE = process.env.UPDATE_METRICS_BASELINE === '1'
const SDK_TIMESTAMP = '2026-12-17T00:05:02.000Z'

const store = require(path.join(ROOT, 'packages/agent/electron/tokenMetrics/turnStore.js'))
const claudeAgent = require(path.join(ROOT, 'packages/agent/electron/claudeAgent.js')).__test__
const codexAgent = require(path.join(ROOT, 'packages/agent/electron/codexAgent.js')).__test__

/** 快照里不进 golden 的字段：回合 id 是生成的，时刻字段是运行当时的。 */
const VOLATILE_KEYS = new Set(['turnId', 'updatedAt', 'finalizedAt', 'completedAt'])
/** 载荷 = 快照去掉这些字段，phase 换名 thinking（K.3.1）。 */
const SNAPSHOT_ONLY_KEYS = Object.freeze([
  'provider', 'chatKey', 'providerSessionId', 'turnId', 'contextSource', 'contextAuthority', 'contextSampleAt', 'sources', 'updatedAt', 'finalizedAt', 'completedAt',
])
/** 两家的 emitter 推给渲染端的字段（extra 另算）。 */
const PAYLOAD_KEYS = Object.freeze([
  'sessionId', 'model', 'thinking', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens',
  'contextUsage', 'contextWindow', 'durationMs', 'costUsd',
])

function scrub(value) {
  if (Array.isArray(value)) return value.map(scrub)
  if (!value || typeof value !== 'object') return value
  const out = {}
  for (const [key, item] of Object.entries(value)) {
    if (VOLATILE_KEYS.has(key)) continue
    out[key] = scrub(item)
  }
  return out
}

/** 与 emitClaudeMetricsViaStore / emitCodexMetricsViaStore 里 safeSend 的对象同一组字段。 */
function toPayload(snapshot, sessionId, model) {
  return {
    sessionId,
    model: model || '',
    thinking: snapshot.phase === 'live',
    inputTokens: snapshot.inputTokens,
    outputTokens: snapshot.outputTokens,
    cacheReadTokens: snapshot.cacheReadTokens,
    cacheCreationTokens: snapshot.cacheCreationTokens,
    contextUsage: snapshot.contextUsage,
    contextWindow: snapshot.contextWindow,
    durationMs: snapshot.durationMs,
    costUsd: snapshot.costUsd,
  }
}

function recordStep(steps, source, result, sessionId, model) {
  const { snapshot, accepted } = result
  steps.push({
    event: source,
    accepted,
    phase: result.phase,
    snapshot: snapshot ? scrub(snapshot) : null,
    payload: snapshot ? toPayload(snapshot, sessionId, model) : null,
  })
}

// ── Claude：按 emitClaudeMetricsViaStore 转交的字段投喂 ─────────────────────

function submitClaude(steps, sample, sessionId, model) {
  const result = store.submitSample({
    provider: 'claude',
    chatKey: sessionId,
    providerSessionId: sample.providerSessionId || '',
    source: sample.source,
    scope: sample.scope,
    allowTurnTokens: sample.allowTurnTokens,
    inputTokens: sample.inputTokens,
    outputTokens: sample.outputTokens,
    cacheReadTokens: sample.cacheReadTokens,
    cacheCreationTokens: sample.cacheCreationTokens,
    contextUsage: sample.contextUsage,
    contextWindow: sample.contextWindow,
    contextSource: sample.contextSource,
    contextSampleAt: sample.contextSampleAt,
    durationMs: sample.durationMs,
    costUsd: sample.costUsd,
  })
  recordStep(steps, sample.source, result, sessionId, model)
  return result
}

function claudeSequence() {
  const { samples, compactBoundary } = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'claude', 'usage-samples.json'), 'utf8'))
  const chatKey = 'golden-claude'
  store.removeStore(chatKey)
  const steps = []
  samples.forEach((sample, index) => {
    store.beginTurn({ provider: 'claude', chatKey, providerSessionId: 'cli-golden' })
    const live = claudeAgent.extractClaudeLiveUsageMetricsFromSdkMessage({ timestamp: SDK_TIMESTAMP, message: { model: sample.model, usage: sample.usage } })
    if (index === 1) {
      // 第二个回合先来一条 compact 边界（只带上下文）。
      const boundary = claudeAgent.extractClaudeCompactBoundaryMetricsFromSdkMessage(compactBoundary.sdkMessage, compactBoundary.model)
      submitClaude(steps, { source: 'context-snapshot', scope: 'session-context', providerSessionId: 'cli-golden', ...boundary }, chatKey, sample.model)
    }
    submitClaude(steps, { source: 'sdk-live', scope: 'turn-live', providerSessionId: 'cli-golden', ...live, durationMs: 1000 + index }, chatKey, sample.model)
    submitClaude(steps, {
      source: 'jsonl-poll', scope: 'turn-live', providerSessionId: 'cli-golden', allowTurnTokens: true,
      inputTokens: live.inputTokens, outputTokens: live.outputTokens, cacheReadTokens: live.cacheReadTokens, cacheCreationTokens: live.cacheCreationTokens,
      contextUsage: live.contextUsage, contextWindow: live.contextWindow, contextSource: live.contextSource, contextSampleAt: live.contextSampleAt,
      durationMs: 2000 + index, costUsd: Number((0.01 * (index + 1)).toFixed(4)),
    }, chatKey, sample.model)
    const final = claudeAgent.buildClaudeFinalTurnMetricsFromResultUsage(sample.usage, sample.model)
    submitClaude(steps, {
      source: 'sdk-result', scope: 'turn-final', providerSessionId: 'cli-golden',
      inputTokens: final.inputTokens, outputTokens: final.outputTokens, cacheReadTokens: final.cacheReadTokens, cacheCreationTokens: final.cacheCreationTokens,
      durationMs: 3000 + index, costUsd: Number((0.02 * (index + 1)).toFixed(4)),
    }, chatKey, sample.model)
    // 定稿之后再来一条 live：不覆盖（K.2.3“定稿之后”）。
    submitClaude(steps, { source: 'jsonl-poll', scope: 'turn-live', providerSessionId: 'cli-golden', allowTurnTokens: true, inputTokens: 999999, outputTokens: 999999, contextUsage: 999999, contextWindow: 1 }, chatKey, sample.model)
  })
  return steps
}

// ── Codex：按 emitCodexMetricsViaStore 转交的字段投喂（不带 scope、allowTurnTokens、contextSampleAt） ──

function submitCodex(steps, sample, sessionId, model) {
  const result = store.submitSample({
    provider: 'codex',
    chatKey: sessionId,
    providerSessionId: sample.providerSessionId || '',
    source: sample.source,
    inputTokens: sample.inputTokens,
    outputTokens: sample.outputTokens,
    cacheReadTokens: sample.cacheReadTokens,
    cacheCreationTokens: sample.cacheCreationTokens,
    contextUsage: sample.contextUsage,
    contextWindow: sample.contextWindow,
    contextSource: sample.contextSource,
    durationMs: sample.durationMs,
    costUsd: sample.costUsd,
  })
  recordStep(steps, sample.source, result, sessionId, model)
  return result
}

function codexSequence() {
  const { samples } = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'codex', 'token-count-samples.json'), 'utf8'))
  const chatKey = 'golden-codex'
  store.removeStore(chatKey)
  const steps = []
  const liveSamples = samples.filter(sample => sample.payload)
  liveSamples.forEach((sample) => {
    store.beginTurn({ provider: 'codex', chatKey, providerSessionId: 'thread-golden' })
    const live = codexAgent.buildCodexMetricsFromTokenCountPayload(sample.payload, sample.options)
    const model = live.model || 'gpt-5'
    submitCodex(steps, {
      source: 'token-count',
      inputTokens: live.inputTokens, outputTokens: live.outputTokens, cacheReadTokens: live.cacheReadTokens, cacheCreationTokens: live.cacheCreationTokens,
      contextUsage: live.contextUsage, contextWindow: live.contextWindow, contextSource: live.contextSource,
      durationMs: live.durationMs, costUsd: live.costUsd,
    }, chatKey, model)
    // 调用处标的是 turn-live，但转交时不带 scope：TurnStore 按来源推断成 session-context，只更新上下文、时长、费用（K.1.2）。
    submitCodex(steps, {
      source: 'jsonl-poll',
      inputTokens: live.inputTokens + 7, outputTokens: live.outputTokens + 7, cacheReadTokens: live.cacheReadTokens + 7, cacheCreationTokens: 0,
      contextUsage: live.contextUsage + 100, contextWindow: live.contextWindow, durationMs: live.durationMs + 500, costUsd: live.costUsd,
    }, chatKey, model)
    submitCodex(steps, {
      source: 'jsonl-poll',
      contextUsage: live.contextUsage + 200, contextWindow: live.contextWindow, durationMs: live.durationMs + 900, costUsd: live.costUsd,
    }, chatKey, model)
    submitCodex(steps, {
      source: 'sdk-result',
      inputTokens: live.inputTokens, outputTokens: live.outputTokens, cacheReadTokens: live.cacheReadTokens, cacheCreationTokens: 0,
      contextUsage: 0, contextWindow: 0, durationMs: live.durationMs + 1200, costUsd: 0,
    }, chatKey, model)
  })
  // 终态 usage 不可信的两个样本：形似会话累计又没有起点时，终值不被采用，快照停在 live。
  for (const sample of samples.filter(item => item.terminal)) {
    store.beginTurn({ provider: 'codex', chatKey, providerSessionId: 'thread-golden' })
    submitCodex(steps, {
      source: 'token-count', inputTokens: 600, outputTokens: 80, cacheReadTokens: 300, cacheCreationTokens: 0,
      contextUsage: 1000, contextWindow: 258400, contextSource: 'usage-estimate', durationMs: 7000, costUsd: 0.001,
    }, chatKey, 'gpt-5')
    const final = codexAgent.buildCodexFinalTurnMetricsFromTerminalUsage(sample.terminal, { ...sample.options, liveSnapshot: store.getCurrentSnapshot(chatKey) })
    // 主进程只在终值带用量字段时才定稿。
    if (Number.isFinite(final.inputTokens)) {
      submitCodex(steps, {
        source: 'sdk-result',
        inputTokens: final.inputTokens, outputTokens: final.outputTokens, cacheReadTokens: final.cacheReadTokens, cacheCreationTokens: final.cacheCreationTokens,
        contextUsage: 0, contextWindow: 0, durationMs: 8000, costUsd: 0,
      }, chatKey, 'gpt-5')
    } else {
      steps.push({ event: 'sdk-result', accepted: false, droppedByMain: final.authority })
    }
  }
  return steps
}

const SEQUENCES = { claude: claudeSequence, codex: codexSequence }
const EXPECTED_DIR = path.join(BASELINE, 'expected', 'turn-store')

for (const [provider, build] of Object.entries(SEQUENCES)) {
  test(`${provider}：同一串样本经 TurnStore 得到的快照与推出的载荷，与 golden 一致`, () => {
    const actual = { provider, note: '快照去掉了 turnId、updatedAt、finalizedAt；载荷与同一步的快照对应。', steps: build() }
    const text = `${JSON.stringify(actual, null, 2)}\n`
    const file = path.join(EXPECTED_DIR, `${provider}.json`)
    if (UPDATE) {
      fs.mkdirSync(EXPECTED_DIR, { recursive: true })
      fs.writeFileSync(file, text, 'utf8')
      return
    }
    assert.ok(fs.existsSync(file), `缺少 tests/baseline/metrics/expected/turn-store/${provider}.json；先用 UPDATE_METRICS_BASELINE=1 生成`)
    assert.equal(text, fs.readFileSync(file, 'utf8'), `${provider} 的 TurnStore golden 与磁盘不一致；确属有意的变化才重录，并在提交说明里写明原因`)
  })
}

test('载荷与快照逐字段对应：去掉快照专属的十个字段，phase 换名 thinking，加上调用方给的 sessionId 与 model', () => {
  for (const [provider, build] of Object.entries(SEQUENCES)) {
    for (const [index, step] of build().entries()) {
      // 没被接受的样本（定稿之后的 live）也会带着当前快照推一次——两家的 emitter 只看 snapshot 在不在。
      if (!step.snapshot) continue
      const derived = {}
      for (const [key, value] of Object.entries(step.snapshot)) {
        if (SNAPSHOT_ONLY_KEYS.includes(key)) continue
        derived[key === 'phase' ? 'thinking' : key] = key === 'phase' ? value === 'live' : value
      }
      assert.deepEqual(step.payload, { ...derived, sessionId: step.payload.sessionId, model: step.payload.model }, `${provider} 第 ${index + 1} 步（${step.event}）`)
      assert.deepEqual(Object.keys(step.payload), [...PAYLOAD_KEYS], `${provider} 第 ${index + 1} 步：载荷的字段变了`)
      // 快照专属字段恰好是那十个（外加去掉了的三个易变字段）——多出别的字段时这条对应关系要重新确认。
      const extra = Object.keys(step.snapshot).filter(key => key !== 'phase' && !SNAPSHOT_ONLY_KEYS.includes(key) && !(key in derived))
      assert.deepEqual(extra, [], `${provider} 第 ${index + 1} 步：快照里出现了对应关系之外的字段`)
    }
  }
})

test('定稿之后 live 不覆盖；session-context 样本不改动当前回合的用量', () => {
  const claude = claudeSequence()
  const finals = claude.filter(step => step.event === 'sdk-result')
  assert.equal(finals.length, 7)
  claude.forEach((step, index) => {
    if (step.event !== 'sdk-result') return
    const after = claude[index + 1]
    assert.equal(after.event, 'jsonl-poll')
    assert.equal(after.accepted, false, '定稿之后的 live 样本不该被接受')
    assert.deepEqual(after.snapshot, step.snapshot, '定稿之后快照不变')
  })
  const codex = codexSequence()
  codex.forEach((poll, index) => {
    if (poll.event !== 'jsonl-poll') return
    const before = codex[index - 1]
    if (before.event !== 'token-count') return
    const tokens = [before.snapshot.inputTokens, before.snapshot.outputTokens, before.snapshot.cacheReadTokens, before.snapshot.cacheCreationTokens]
    assert.equal(poll.accepted, true)
    assert.deepEqual([poll.snapshot.inputTokens, poll.snapshot.outputTokens, poll.snapshot.cacheReadTokens, poll.snapshot.cacheCreationTokens], tokens, 'jsonl-poll 不改动当前回合的用量')
    assert.equal(poll.snapshot.contextUsage, before.snapshot.contextUsage + 100, 'jsonl-poll 只更新上下文、时长、费用')
  })
})

/** 源码锚点：主进程的 emitter 转交给 TurnStore 的字段、推给渲染端的字段，与本测试的投喂和载荷是同一组。 */
function keysOfObjectLiteral(source, anchor) {
  const start = source.indexOf(anchor)
  assert.ok(start >= 0, `源码锚点不见了：${anchor}`)
  const open = source.indexOf('{', start)
  let depth = 0
  let end = open
  for (; end < source.length; end += 1) {
    if (source[end] === '{') depth += 1
    else if (source[end] === '}') { depth -= 1; if (depth === 0) break }
  }
  // 字段按“四个空格缩进、后接冒号或逗号”取：对象字面量里有简写（sessionId,）也有键值对。
  return [...source.slice(open, end + 1).matchAll(/^ {4}([A-Za-z_]\w*)\s*[:,]/gm)].map(match => match[1]).filter(key => key !== 'extra')
}

test('源码锚点：两家 emitter 转交与推送的字段清单没有变', () => {
  const claudeSource = fs.readFileSync(path.join(ROOT, 'packages/agent/electron/claudeAgent.js'), 'utf8')
  const codexSource = fs.readFileSync(path.join(ROOT, 'packages/agent/electron/codexAgent.js'), 'utf8')
  for (const [source, channel] of [[claudeSource, 'CLAUDE_CHANNELS.AGENT_METRICS'], [codexSource, 'CODEX_CHANNELS.AGENT_METRICS']]) {
    assert.deepEqual(keysOfObjectLiteral(source, `safeSend(sender, ${channel}, {`), [...PAYLOAD_KEYS], `${channel} 推送的字段变了`)
  }
  assert.deepEqual(keysOfObjectLiteral(claudeSource, 'submitSample({'), [
    'provider', 'chatKey', 'providerSessionId', 'source', 'scope', 'allowTurnTokens',
    'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'contextUsage', 'contextWindow', 'contextSource', 'contextSampleAt', 'durationMs', 'completedAt', 'costUsd',
  ])
  assert.deepEqual(keysOfObjectLiteral(codexSource, 'submitSample({'), [
    'provider', 'chatKey', 'providerSessionId', 'source',
    'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreationTokens', 'contextUsage', 'contextWindow', 'contextSource', 'durationMs', 'completedAt', 'costUsd',
  ])
})
