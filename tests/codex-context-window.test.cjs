'use strict';

/**
 * Unit tests for codex/contextWindow.js + Codex 500K context window propagation.
 */

const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const {
  getCodexContextWindowForModel,
  toPositiveNumber,
  pickCodexContextUsage,
  pickCodexContextWindow,
  estimateCodexCostUsd,
} = require('../packages/agent/electron/codex/contextWindow.js')

// ---- getCodexContextWindowForModel ----

function runModelWindowTests() {
  assert.equal(getCodexContextWindowForModel(''), 258400)
  assert.equal(getCodexContextWindowForModel(null), 258400)
  assert.equal(getCodexContextWindowForModel(undefined), 258400)
  assert.equal(getCodexContextWindowForModel('gpt-5'), 258400)
  assert.equal(getCodexContextWindowForModel('gpt-5-turbo'), 258400)
  assert.equal(getCodexContextWindowForModel('gpt-4'), 128000)
  assert.equal(getCodexContextWindowForModel('gpt-4-turbo'), 128000)
  // 'gpt-4o' 分支先于 'gpt-4'（1f3bcd0 起 gpt-4o* 专用 200K 窗口）
  assert.equal(getCodexContextWindowForModel('gpt-4o'), 200000)
  assert.equal(getCodexContextWindowForModel('gpt-4o-mini'), 200000)
  assert.equal(getCodexContextWindowForModel('o1'), 200000)
  assert.equal(getCodexContextWindowForModel('o3-mini'), 200000)
  assert.equal(getCodexContextWindowForModel('claude-3.5-sonnet'), 200000)
  assert.equal(getCodexContextWindowForModel('unknown-model'), 258400)

  // Domestic models default context windows
  assert.equal(getCodexContextWindowForModel('kimi-k2.5'), 262144)
  assert.equal(getCodexContextWindowForModel('moonshotai/kimi-k2.5'), 262144)
  assert.equal(getCodexContextWindowForModel('k2.5'), 262144)
  assert.equal(getCodexContextWindowForModel('k2p5'), 262144)
  assert.equal(getCodexContextWindowForModel('qwen3-coder-plus'), 262144)
  assert.equal(getCodexContextWindowForModel('qwq-32b'), 262144)
  assert.equal(getCodexContextWindowForModel('coder-plus'), 262144)
  assert.equal(getCodexContextWindowForModel('qwen2.5-coder-32b'), 131072)
  assert.equal(getCodexContextWindowForModel('glm-5.1'), 200000)
  assert.equal(getCodexContextWindowForModel('zai-org/GLM-5.1'), 200000)
  assert.equal(getCodexContextWindowForModel('chatglm3-6b'), 200000)
  assert.equal(getCodexContextWindowForModel('codegeex-4'), 200000)
  assert.equal(getCodexContextWindowForModel('MiniMaxAI/MiniMax-M2.7'), 204800)
  assert.equal(getCodexContextWindowForModel('abab6.5'), 204800)
  assert.equal(getCodexContextWindowForModel('m2.5'), 204800)
  assert.equal(getCodexContextWindowForModel('doubao-seed-2.0-code'), 256000)
  assert.equal(getCodexContextWindowForModel('seed-1.6'), 256000)
  assert.equal(getCodexContextWindowForModel('ark-code-latest'), 256000)
  assert.equal(getCodexContextWindowForModel('Pro/deepseek-ai/DeepSeek-V3.2'), 131072)
  assert.equal(getCodexContextWindowForModel('hunyuan-code'), 131072)
  assert.equal(getCodexContextWindowForModel('step-3'), 131072)
  assert.equal(getCodexContextWindowForModel('ernie-4.5-turbo'), 131072)
  assert.equal(getCodexContextWindowForModel('yi-1.5-34b'), 131072)
}

// ---- toPositiveNumber ----

function runToPositiveNumberTests() {
  assert.equal(toPositiveNumber(), 0)
  assert.equal(toPositiveNumber(0), 0)
  assert.equal(toPositiveNumber(-1), 0)
  assert.equal(toPositiveNumber(NaN), 0)
  assert.equal(toPositiveNumber(Infinity), 0)
  assert.equal(toPositiveNumber(42), 42)
  assert.equal(toPositiveNumber(0, 0, 5), 5)
  assert.equal(toPositiveNumber(null, undefined, 3.14), 3.14)
  assert.equal(toPositiveNumber('10'), 10)
  assert.equal(toPositiveNumber('0'), 0)
}

// ---- pickCodexContextUsage ----

function runContextUsageTests() {
  assert.equal(pickCodexContextUsage(), 0)
  assert.equal(pickCodexContextUsage({}), 0)
  assert.equal(pickCodexContextUsage({ context_usage: 50000 }), 50000)
  assert.equal(pickCodexContextUsage({ context_token_usage: 60000 }), 60000)
  assert.equal(pickCodexContextUsage({}, { context_tokens: 70000 }), 70000)
  // Fallback to last_token_usage.total_tokens
  assert.equal(pickCodexContextUsage({ last_token_usage: { total_tokens: 80000 } }), 80000)
  // Explicit wins over fallback
  assert.equal(pickCodexContextUsage(
    { context_usage: 50000, last_token_usage: { total_tokens: 80000 } }
  ), 50000)
}

// ---- pickCodexContextWindow ----

function runContextWindowTests() {
  assert.equal(pickCodexContextWindow(), 0)
  assert.equal(pickCodexContextWindow({}, {}, 1000), 1000)
  assert.equal(pickCodexContextWindow({ model_context_window: 200000 }), 200000)
  assert.equal(pickCodexContextWindow({ context_window: 128000 }), 128000)
  assert.equal(pickCodexContextWindow({}, { context_window_size: 100000 }), 100000)
}

// ---- estimateCodexCostUsd ----

function runCostEstimateTests() {
  assert.equal(estimateCodexCostUsd(0, 0, 0), 0)
  assert.equal(estimateCodexCostUsd(1000000, 0, 0), 1.25)
  assert.equal(estimateCodexCostUsd(0, 1000000, 0), 10.0)
  assert.equal(estimateCodexCostUsd(0, 0, 1000000), 0.125)
  // Typical call: 100K input, 5K output, 20K cache read
  const cost = estimateCodexCostUsd(100000, 5000, 20000)
  assert.ok(cost > 0.175 && cost < 0.18, `expected ~0.1775, got ${cost}`)
}

// ---- Codex 500K propagation & APISetting refresh ----

async function runCodex500kPropagationTests() {
  const confStores = new Map()
  class MemoryConf {
    constructor({ name }) {
      if (!confStores.has(name)) confStores.set(name, new Map())
      this.values = confStores.get(name)
    }
    get(key, fallback) {
      return this.values.has(key) ? this.values.get(key) : fallback
    }
    set(key, value) {
      this.values.set(key, value)
    }
    delete(key) {
      this.values.delete(key)
    }
  }

  const confPath = require.resolve('electron-conf')
  const prevConf = require.cache[confPath]
  require.cache[confPath] = {
    id: confPath,
    filename: confPath,
    loaded: true,
    exports: { Conf: MemoryConf },
    children: [],
    parent: null,
    path: confPath,
    isPreloading: false,
  }

  const agentPath = require.resolve('../packages/agent/electron/codexAgent.js')
  delete require.cache[agentPath]
  const { __test__: codexTest } = require('../packages/agent/electron/codexAgent.js')

  const conf = new MemoryConf({ name: 'mindcraft-codex' })
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-ctx-500k-'))
  const rolloutPath = path.join(tmpDir, 'rollout-500k.jsonl')
  const rows = [
    { timestamp: '2026-12-20T10:00:00.000Z', type: 'session_meta', payload: { model: 'gpt-5.4', cwd: tmpDir } },
    { timestamp: '2026-12-20T10:00:01.000Z', type: 'event_msg', payload: { type: 'user_message', message: 'hi' } },
    {
      timestamp: '2026-12-20T10:00:02.000Z',
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: { input_tokens: 12000, cached_input_tokens: 2000, output_tokens: 300, total_tokens: 12300 },
          last_token_usage: { input_tokens: 12000, cached_input_tokens: 2000, output_tokens: 300, total_tokens: 12300 },
          model_context_window: 258400,
        },
      },
    },
    { timestamp: '2026-12-20T10:00:03.000Z', type: 'event_msg', payload: { type: 'task_complete', duration_ms: 2000 } },
  ]
  fs.writeFileSync(rolloutPath, rows.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8')

  try {
    // 1. Auto-compact > 258400 elevates model_context_window; <= 258400 keeps existing behavior
    assert.deepEqual(codexTest.buildCodexModelConfig({}, 0, 120000), {
      model_auto_compact_token_limit: 120000,
    })
    assert.deepEqual(codexTest.buildCodexModelConfig({}, 0, 500000), {
      model_context_window: 500000,
      model_auto_compact_token_limit: 500000,
    })
    assert.deepEqual(codexTest.buildCodexModelConfig({}, 300000, 500000), {
      model_context_window: 300000,
      model_auto_compact_token_limit: 300000,
    })

    // 2. Global user setting wins over legacy provider contextWindow in mergeCodexRequestRuntime
    conf.set('runtime', { contextWindow: 500000 })
    const mergedGlobal = codexTest.mergeCodexRequestRuntime(
      { contextWindow: 500000, model: 'old-model' },
      { apiKey: 'k', baseURL: 'https://api.example.com/v1', model: 'gpt-5.4', contextWindow: 258400, apiFormat: 'responses' },
    )
    assert.equal(mergedGlobal.contextWindow, 500000)

    // 3. buildCodexMetricsFromTokenCountPayload prefers configuredContextWindow over CLI 258400
    const live500k = codexTest.buildCodexMetricsFromTokenCountPayload({
      info: {
        last_token_usage: { input_tokens: 5000, output_tokens: 200, total_tokens: 5200 },
        model_context_window: 258400,
      },
    }, { model: 'gpt-5.4', configuredContextWindow: 500000 })
    assert.equal(live500k.contextWindow, 500000)

    const liveAuto = codexTest.buildCodexMetricsFromTokenCountPayload({
      info: {
        last_token_usage: { input_tokens: 5000, output_tokens: 200, total_tokens: 5200 },
        model_context_window: 258400,
      },
    }, { model: 'gpt-5.4', configuredContextWindow: 0 })
    assert.equal(liveAuto.contextWindow, 258400)

    // 4. Idle session + historical JSONL + _metricsAggregateCache hit all reflect global 500K and reset cleanly
    codexTest.clearCodexJsonlCaches()
    conf.set('runtime', {})
    const idleDefault = await codexTest.queryCodexStatusBarMetrics({
      sessionId: 'idle-session-500k',
      filePath: rolloutPath,
      model: 'gpt-5.4',
      cwd: tmpDir,
    })
    assert.equal(idleDefault.contextWindow, 258400)

    // Now set global context window to 500000 -> cache hit & lightOnly must immediately return 500000
    conf.set('runtime', { contextWindow: 500000 })
    const idle500k = await codexTest.queryCodexStatusBarMetrics({
      sessionId: 'idle-session-500k',
      filePath: rolloutPath,
      model: 'gpt-5.4',
      cwd: tmpDir,
    })
    assert.equal(idle500k.contextWindow, 500000)

    const lightOnly500k = await codexTest.queryCodexStatusBarMetrics({
      sessionId: 'idle-session-500k',
      filePath: rolloutPath,
      model: 'gpt-5.4',
      cwd: tmpDir,
      lightOnly: true,
    })
    assert.equal(lightOnly500k.contextWindow, 500000)

    // Only autoCompactWindow = 500000 (contextWindow = 0) also elevates idle status bar to 500000
    conf.set('runtime', { autoCompactWindow: 500000 })
    assert.equal(codexTest.resolveEffectiveCodexContextWindow('idle-session-500k'), 500000)
    const elevatedIdle = await codexTest.queryCodexStatusBarMetrics({
      sessionId: 'idle-session-500k',
      filePath: rolloutPath,
      model: 'gpt-5.4',
      cwd: tmpDir,
    })
    assert.equal(elevatedIdle.contextWindow, 500000)

    // Clearing both restores JSONL 258400 even with cache warm
    conf.set('runtime', {})
    const restoredIdle = await codexTest.queryCodexStatusBarMetrics({
      sessionId: 'idle-session-500k',
      filePath: rolloutPath,
      model: 'gpt-5.4',
      cwd: tmpDir,
    })
    assert.equal(restoredIdle.contextWindow, 258400)

    // 5. APISetting.vue dispatches provider activation event on context & compact window updates
    const apiSettingSrc = fs.readFileSync(
      path.join(__dirname, '..', 'packages', 'agent', 'src', 'components', 'codeX', 'components', 'APISetting.vue'),
      'utf8',
    )
    assert.match(apiSettingSrc, /new CustomEvent\('mindcraft-provider-activated', \{ detail: \{ agent: 'codeX' \} \}\)/)
    const saveCtxBlock = apiSettingSrc.slice(
      apiSettingSrc.indexOf('async function saveGlobalContextWindow()'),
      apiSettingSrc.indexOf('// ---- 自动压缩阈值'),
    )
    assert.equal((saveCtxBlock.match(/notifyContextSettingActivated\(\)/g) || []).length, 2)
    const compactBlock = apiSettingSrc.slice(
      apiSettingSrc.indexOf('async function saveCompactWindow()'),
      apiSettingSrc.indexOf('// ── 渠道区'),
    )
    assert.equal((compactBlock.match(/notifyContextSettingActivated\(\)/g) || []).length, 2)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
    if (prevConf) require.cache[confPath] = prevConf
    else delete require.cache[confPath]
  }
}

// ---- runner ----

async function run() {
  runModelWindowTests()
  runToPositiveNumberTests()
  runContextUsageTests()
  runContextWindowTests()
  runCostEstimateTests()
  await runCodex500kPropagationTests()
  console.log('codex context window tests passed')
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
