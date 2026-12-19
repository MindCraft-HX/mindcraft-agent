import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import {
  BASELINE, COMMON_METRICS_KEYS, PAYLOAD_FILES, PROVIDERS, ROOT, USAGE_API_KEYS,
  comparedKeys, createPanel, payloadKeys, readPayloads, replayStatusBar, readPanelSource,
} from './baseline/metrics/statusBarHarness.mjs'

/**
 * 状态栏 golden（阶段 3，K.3.1；附录 K.2.4 第 1、2 条，K.3.1 表第二行）。
 *
 * tests/baseline/metrics/expected/status-bar/<provider>.json：四家的真实 AGENT_METRICS 载荷逐份并进 tab.metrics 之后，
 * buildStatusBarMetricsView 的输出，每一步一条。由改动前的接线生成（STATUS_BAR_PANEL_REV 指向那个提交），
 * 三个面板改调公共投影之后 golden 不变，才算等价。
 *
 * 有意重录：UPDATE_STATUS_BAR_GOLDEN=1 STATUS_BAR_PANEL_REV=<改动前的提交> node --test tests/metrics-status-bar-golden.test.mjs
 * 只在提交说明里写明原因时才重录。
 */
const UPDATE = process.env.UPDATE_STATUS_BAR_GOLDEN === '1'
const PANEL_REV = process.env.STATUS_BAR_PANEL_REV || ''
// 有意重录时只动需要重录的那一家（逗号分隔），别家的 golden 原样留在磁盘上。
const ONLY = (process.env.STATUS_BAR_GOLDEN_ONLY || '').split(',').filter(Boolean)
const GOLDEN_DIR = path.join(BASELINE, 'expected', 'status-bar')
const PROVIDER_IDS = Object.keys(PROVIDERS)

function buildGolden(provider, rev = PANEL_REV) {
  const events = readPayloads(provider)
  const { steps } = replayStatusBar(provider, events, { rev })
  return {
    provider,
    payloads: PAYLOAD_FILES[provider],
    panel: PROVIDERS[provider].panel,
    comparedKeys: comparedKeys(provider),
    steps,
    // 来源说明，不参与比对：生成这份 golden 时三个面板源码所在的提交（空串表示当时的工作区）。
    generated: { panelRev: rev || 'working-tree' },
  }
}

/** 参与比对的部分：去掉 generated（它只记录这份 golden 是从哪个提交的面板生成的）。 */
function comparable(golden) {
  const { generated, ...rest } = golden
  return JSON.stringify(rest, null, 2) + '\n'
}

function sameText(actualText, expectedText, label) {
  if (actualText === expectedText) return
  const actualLines = actualText.split('\n')
  const expectedLines = expectedText.split('\n')
  let index = 0
  while (index < actualLines.length && index < expectedLines.length && actualLines[index] === expectedLines[index]) index += 1
  assert.fail(`${label} 与 golden 不一致，第一处差异在第 ${index + 1} 行：
  期望: ${expectedLines[index] ?? '<文件结束>'}
  实际: ${actualLines[index] ?? '<文件结束>'}
  这一份 golden 由改动前的接线生成：接线改完之后出现差异，说明新接线不等价。确属有意的变化才重录，并在提交说明里写明原因。`)
}

for (const provider of PROVIDER_IDS) {
  test(`${provider}：真实载荷序列并进 tab.metrics 后的状态栏对象与 golden 一致`, { skip: ONLY.length > 0 && !ONLY.includes(provider) }, () => {
    // 比对 golden 一律用工作区的面板；STATUS_BAR_PANEL_REV 只在重录时决定用哪一份面板源码生成，
    // 以及在下面那条“与改动前逐步比对”里当参照。
    const actual = buildGolden(provider, UPDATE ? PANEL_REV : '')
    const file = path.join(GOLDEN_DIR, `${provider}.json`)
    if (UPDATE) {
      fs.mkdirSync(GOLDEN_DIR, { recursive: true })
      fs.writeFileSync(file, `${JSON.stringify(actual, null, 2)}\n`, 'utf8')
      return
    }
    assert.ok(fs.existsSync(file), `缺少 ${path.relative(ROOT, file).split(path.sep).join('/')}；先按本文件头部说明生成`)
    const expected = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(typeof expected.generated?.panelRev, 'string', `${provider} 的 golden 缺少来源说明（generated.panelRev）`)
    sameText(comparable(actual), comparable(expected), `${provider} 状态栏 golden`)
  })
}

/**
 * 与改动前的接线逐步比对。STATUS_BAR_PANEL_REV 指向改动前的提交时才跑：同一串载荷分别喂给那个提交的面板函数
 * 与工作区的面板函数，每一步的状态栏对象必须相同——除非这一家声明了已知的有意差异。
 */
/** 派生字段的源字段：改动前的代码把它们原样带进快照，现在的 adapter 把它们映射成公共键。 */
const MAPPING_SOURCE_KEYS = { antigravity: ['contextUsed', 'contextSize'] }

const KNOWN_DIFFERENCES = {
  claude: null,
  codex: null,
  workbuddy: null,
  // Antigravity：K.7 第 3 条的上下文映射（contextUsed / contextSize → contextUsage / contextWindow）是有意的可见变化。
  // 除这两个字段之外，同一步的其余字段必须相同；映射后的值必须等于那一步载荷里的 contextUsed / contextSize。
  antigravity: (oldStep, newStep) => {
    const split = (view) => {
      const { contextUsed, contextSize, contextUsage, contextWindow, ...rest } = view
      return { rest: JSON.stringify(rest), contextUsed, contextSize, contextUsage, contextWindow }
    }
    const before = split(oldStep.view)
    const after = split(newStep.view)
    if (before.rest !== after.rest) return false
    // 改动前这一步带过原始字段：映射后的公共键必须等于它们；没带过（回合刚开始、还没来载荷）：公共键保持原值。
    if (before.contextUsed !== undefined || before.contextSize !== undefined) {
      return after.contextUsage === before.contextUsed && after.contextWindow === before.contextSize
    }
    return after.contextUsage === before.contextUsage && after.contextWindow === before.contextWindow
  },
}

if (PANEL_REV) {
  for (const provider of PROVIDER_IDS) {
    test(`${provider}：工作区的接线与改动前（${PANEL_REV.slice(0, 7)}）逐步得到同一个状态栏对象`, { skip: ONLY.length > 0 && !ONLY.includes(provider) }, () => {
      const events = readPayloads(provider)
      // 映射的源字段（Antigravity 的 contextUsed / contextSize）不在现在的声明里，但改动前的代码把它们带进了快照：
      // 两边都按“现在的字段加源字段”取，才看得出差异只有映射这一处。
      const keys = [...comparedKeys(provider), ...(MAPPING_SOURCE_KEYS[provider] || [])]
      const before = replayStatusBar(provider, events, { rev: PANEL_REV, keys }).steps
      const after = replayStatusBar(provider, events, { keys }).steps
      assert.equal(after.length, before.length, '步骤数变了')
      const allowed = KNOWN_DIFFERENCES[provider]
      const differences = []
      before.forEach((old, index) => {
        const now = after[index]
        assert.equal(now.event, old.event, `第 ${index + 1} 步的事件类型变了`)
        assert.equal(now.seq, old.seq, `第 ${index + 1} 步的序号变了`)
        if (JSON.stringify(now.view) === JSON.stringify(old.view)) return
        if (allowed && allowed(old, now, events)) differences.push(index)
        else differences.push(`第 ${index + 1} 步（${old.event} seq ${old.seq}）：改动前 ${JSON.stringify(old.view)}；工作区 ${JSON.stringify(now.view)}`)
      })
      const unexpected = differences.filter(item => typeof item === 'string')
      assert.deepEqual(unexpected, [], `${provider} 的新接线与改动前不等价`)
      if (!allowed) assert.deepEqual(differences, [], `${provider} 没有声明已知差异，却出现了差异`)
    })
  }
}

// ── 配套的不变量 ────────────────────────────────────────────────────────────

test('四家的载荷样本：至少一个回合、多份推送，推送都带应用会话键；声明之外的键只有没有读者的那些', () => {
  const undeclared = {
    // Claude 的 sdk-result 样本附带的回合数：没有任何读者。
    claude: ['numTurns'],
    // Codex 的查询结果附带上下文来源的标记：没有任何读者（渲染端不读 contextSource）。
    codex: ['contextSource'],
    workbuddy: [],
    // Antigravity 的上下文字段名与公共键不同：不进快照，由 adapter 映射成 contextUsage / contextWindow（K.7 第 3 条）。
    antigravity: ['contextUsed', 'contextSize'],
  }
  for (const provider of PROVIDER_IDS) {
    const events = readPayloads(provider)
    const pushes = events.filter(event => event.kind === 'push')
    const phases = [...new Set(events.map(event => event.phase).filter(phase => phase !== 'reopen'))]
    assert.ok(phases.length >= 1, `${provider}：载荷样本里没有回合`)
    assert.ok(pushes.length >= 2, `${provider}：推送少于两份，锁不住“按先后合并”`)
    for (const event of pushes) {
      assert.equal(typeof event.payload.sessionId, 'string', `${provider} seq ${event.seq}：推送没有带应用会话键`)
      assert.ok(event.payload.sessionId.length > 0, `${provider} seq ${event.seq}：应用会话键是空的`)
    }
    const declared = new Set([...PROVIDERS[provider].adapter.keys, ...USAGE_API_KEYS])
    for (const key of payloadKeys(events)) {
      if (declared.has(key) || key === 'thinking') continue
      assert.ok(undeclared[provider].includes(key), `${provider}：载荷里的 ${key} 既没有声明、也没有登记为“没有读者的键”`)
    }
  }
})

test('渲染端读取 tab.metrics 时只读声明过的字段（投影丢掉的键确实没有读者）', () => {
  const declared = new Set([...COMMON_METRICS_KEYS, ...USAGE_API_KEYS])
  // 正则命中的字符串，不是属性读取：agentProtocol 里的事件名 'metrics.updated' / 'metrics.query'，
  // codeX/index.vue 的 perfCount 标签 `metrics.reason.${reason}`。
  const exceptions = new Set([
    'agentCommon/runtime/agentProtocolConstants.mjs:query',
    'agentCommon/runtime/agentProtocolConstants.mjs:updated',
    'agentCommon/runtime/agentProtocol.mjs:updated',
    'codeX/index.vue:reason',
    // 共用壳取的是 panelProfile 里的声明（profile.metrics.adapter），不是 tab.metrics 的字段。
    'agentCommon/components/CliAgentPanelShell.vue:adapter',
  ])
  const reads = scanMetricReads(path.join(ROOT, 'packages/agent/src/components'))
  const offenders = [...reads]
    .filter(([file, key]) => !declared.has(key) && !exceptions.has(`${file}:${key}`))
    .map(([file, key]) => `  ${file}: metrics.${key}`)
  assert.deepEqual(offenders, [], [
    '渲染端读了没有声明进快照的字段：公共投影不会把它并进 tab.metrics。若是状态栏要显示的字段，把它加进对应 adapter 的附加键；',
    '若只是字符串或无关的同名对象，加进本测试的 exceptions 并写明。',
  ].join('\n'))
})

/** 扫描 .vue / .js / .mjs：`metrics.x`、`metrics?.x`、`props.metrics.x`，以及 StatusBarMetrics.vue 里的 `m.value.x`。 */
function scanMetricReads(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) { scanMetricReads(full, out); continue }
    if (!/\.(vue|js|mjs)$/.test(entry.name)) continue
    const source = fs.readFileSync(full, 'utf8')
    const relative = path.relative(path.join(ROOT, 'packages/agent/src/components'), full).split(path.sep).join('/')
    const patterns = [/\bmetrics(?:\?\.|\.)([A-Za-z_]\w*)/g, /\bprops\.metrics(?:\?\.|\.)([A-Za-z_]\w*)/g]
    if (entry.name === 'StatusBarMetrics.vue') patterns.push(/\bm\.value\.([A-Za-z_]\w*)/g)
    for (const pattern of patterns) {
      for (const match of source.matchAll(pattern)) out.push([relative, match[1]])
    }
  }
  return out
}

test('K.7 第 1 条：缺字段的样本不用 0 覆盖已知值；载荷里显式给的 0 原样写入', () => {
  // 走面板真实的 onMetricsUpdate：先把一份带全部字段的载荷并进去，再推一份缺字段的载荷。
  const full = {
    sessionId: 's1', model: 'm', thinking: false,
    inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheCreationTokens: 0,
    contextUsage: 5000, contextWindow: 200000, durationMs: 4321, costUsd: 0.5, speedOutputPerSec: 12,
    gitBranch: 'main', gitChanges: 2,
  }
  for (const provider of PROVIDER_IDS) {
    const panel = createPanel(provider)
    panel.bind('s1', 'm')
    panel.turnStart()
    panel.push(full)
    panel.done()
    const before = panel.view()
    assert.equal(before.inputTokens, 100, provider)
    // 只带会话与型号的推送（Codex 回合刚开始时就是这样一份）：用量、上下文、时长都保持原值。
    panel.push({ sessionId: 's1', model: 'm' })
    const after = panel.view()
    for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'contextUsage', 'contextWindow', 'durationMs', 'costUsd', 'gitBranch', 'gitChanges']) {
      assert.equal(after[key], before[key], `${provider}：缺字段的样本把 ${key} 覆盖了`)
    }
    // 显式的 0 是翻译层的合法值，原样写入。
    panel.push({ sessionId: 's1', outputTokens: 0, inputTokens: 0 })
    assert.equal(panel.view().inputTokens, 0, provider)
    assert.equal(panel.view().outputTokens, 0, provider)
    assert.equal(panel.view().cacheReadTokens, 300, `${provider}：没带的字段不该变`)
  }
})

test('三个面板的回合起始都只继承上下文：上一回合的用量、时长、费用清零', () => {
  const full = {
    sessionId: 's1', model: 'm', thinking: false,
    inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheCreationTokens: 0,
    contextUsage: 5000, contextWindow: 200000, durationMs: 4321, costUsd: 0.5, speedOutputPerSec: 12,
  }
  for (const provider of PROVIDER_IDS) {
    const panel = createPanel(provider)
    panel.bind('s1', 'm')
    panel.turnStart()
    panel.push(full)
    panel.done()
    const next = panel.turnStart()
    assert.deepEqual(
      { input: next.inputTokens, output: next.outputTokens, cache: next.cacheReadTokens, duration: next.durationMs, speed: next.speedOutputPerSec },
      { input: 0, output: 0, cache: 0, duration: 0, speed: 0 },
      provider,
    )
    // 现状：回合起始的清零清单（buildAgentTurnMetrics）不含 costUsd——状态栏不显示费用，首份推送会把它覆盖。
    // 这里固定现状，不代表认可。
    assert.equal(next.costUsd, 0.5, `${provider}：costUsd 不在回合起始的清零清单里（现状）`)
    assert.equal(next.contextUsage, 5000, `${provider}：新回合应继承同一会话上一回合的上下文`)
    assert.equal(next.contextWindow, 200000, provider)
    assert.equal(next.thinking, true, provider)
  }
})

test('回放台切的是面板里的原文：三处 onMetricsUpdate 与查询结果的合并都还能切出来', () => {
  // 切片靠锚点：面板改动挪动了这些函数，回放台要跟着改——这里把锚点失配变成一条明确的失败。
  // Claude 已切到共用壳：onMetricsUpdate / 回合起始都来自壳，adapter 由 profile 声明；
  // 查询结果由 claudePanelRuntime.refreshMetricsForChat 主动拉取后喂给壳的 metricsCallback。
  const claudeWrapper = readPanelSource('packages/agent/src/components/claudeCode/index.vue')
  assert.ok(claudeWrapper.includes('<CliAgentPanelShell'))
  const claudeShell = readPanelSource(PROVIDERS.claude.panel)
  assert.ok(claudeShell.includes('function onMetricsUpdate(data) {'))
  assert.ok(claudeShell.includes('runtime.markTurnAccepted(tab, {'))
  assert.ok(claudeShell.includes('const { increment: metricsPayload, thinking: metricsThinking } = profile.metrics.adapter.project(data)'))
  const claudeProfile = fs.readFileSync(
    path.join(ROOT, 'packages/agent/src/components/claudeCode/panelProfile.mjs'),
    'utf8',
  )
  assert.match(claudeProfile, /adapter:\s*claudeShellMetricsAdapter/)
  const claudeRuntime = fs.readFileSync(
    path.join(ROOT, 'packages/agent/src/components/claudeCode/utils/claudePanelRuntime.mjs'),
    'utf8',
  )
  assert.ok(claudeRuntime.includes('claudeAgentQueryMetrics'))
  assert.ok(claudeRuntime.includes('claudeRuntime.metricsCallback?.({'))
  // CodeX 已切到共用壳：onMetricsUpdate / 回合起始都来自壳，adapter 由 profile 声明；
  // 查询结果由 codexPanelRuntime.refreshMetricsForChat 主动拉取后喂给壳的 metricsCallback。
  const codexShell = readPanelSource(PROVIDERS.codex.panel)
  assert.ok(codexShell.includes('function onMetricsUpdate(data) {'))
  assert.ok(codexShell.includes('runtime.markTurnAccepted(tab, {'))
  assert.ok(codexShell.includes('const { increment: metricsPayload, thinking: metricsThinking } = profile.metrics.adapter.project(data)'))
  const codexProfile = fs.readFileSync(
    path.join(ROOT, 'packages/agent/src/components/codeX/panelProfile.mjs'),
    'utf8',
  )
  assert.match(codexProfile, /adapter:\s*codexMetricsAdapter/)
  const codexRuntime = fs.readFileSync(
    path.join(ROOT, 'packages/agent/src/components/codeX/utils/codexPanelRuntime.mjs'),
    'utf8',
  )
  assert.ok(codexRuntime.includes('codexAgentQueryMetrics'))
  assert.ok(codexRuntime.includes('codexRuntime.metricsCallback?.({'))
  const shell = readPanelSource(PROVIDERS.workbuddy.panel)
  assert.ok(shell.includes('function onMetricsUpdate(data) {'))
  assert.ok(shell.includes('runtime.markTurnAccepted(tab, {'))
})
