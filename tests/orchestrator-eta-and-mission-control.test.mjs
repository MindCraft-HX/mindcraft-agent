import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { createRenderer, h, inject, nextTick, ref } from 'vue'

const require = createRequire(import.meta.url)
const ROOT = new URL('..', import.meta.url)
const read = relative => fs.readFileSync(new URL(relative, ROOT), 'utf8')

// provider 注册表先于编排核心初始化（与既有编排用例一致）
require('../packages/agent/electron/providers')
const eta = require('../packages/agent/electron/shared/orchestratorEta')
const orchestrator = require('../packages/agent/electron/shared/orchestrator')

const ORCH_PANEL = 'packages/agent/src/components/agentCommon/OrchestratorPanel.vue'
const TOP_DOCK = 'packages/agent/src/components/agentCommon/TopDock.vue'
const TOOL_ORCH = 'packages/agent/src/components/agentCommon/components/messages/tools/ToolOrchestrator.vue'
const NOW = 1_769_000_000_000

const { checkStyle, checkTemplate, loadLocales, loadSfc, renderComponent, textOf, translateWith } = await import('./helpers/sfc-ssr.mjs')
const locales = loadLocales()
const capabilitiesModule = await import('../packages/agent/src/components/agentCommon/runtime/providerCapabilities.mjs')
const modelDisplayModule = await import('../packages/agent/src/components/agentCommon/utils/modelDisplay.mjs')
const orchestratorCardModule = await import('../packages/agent/src/components/agentCommon/components/messages/tools/orchestratorCard.mjs')
const { renderContent, sliceMarkdownAtSafeBoundary } = await import('../packages/agent/src/components/agentCommon/render.js')

const panelModules = {
  './runtime/providerCapabilities.mjs': capabilitiesModule,
  './utils/modelDisplay.mjs': modelDisplayModule,
  './components/messages/tools/orchestratorCard.mjs': orchestratorCardModule,
}

// ── 脚手架：可控时钟 / 可控定时器 / 无 DOM 挂载 ─────────────────────────────
function useFakeClock(context, startMs = NOW) {
  const clock = { now: startMs }
  context.mock.method(Date, 'now', () => clock.now)
  return clock
}

function useFakeTimers(context, { timeouts = false } = {}) {
  const intervals = new Map()
  let seq = 1000
  context.mock.method(globalThis, 'setInterval', (fn, ms) => {
    const id = ++seq
    intervals.set(id, { fn, ms })
    return id
  })
  context.mock.method(globalThis, 'clearInterval', id => intervals.delete(id))
  if (timeouts) {
    const pending = new Set()
    context.mock.method(globalThis, 'setTimeout', (fn, ms) => {
      const timer = { fn, ms }
      pending.add(timer)
      return timer
    })
    context.mock.method(globalThis, 'clearTimeout', timer => pending.delete(timer))
  }
  return { intervals, tickAll() { for (const { fn } of [...intervals.values()]) fn() } }
}

function stubWindow(context, electronAPI) {
  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  globalThis.document = { hidden: false, addEventListener() {}, removeEventListener() {} }
  // performance：vue-i18n 的 devtools 计时钩子在 inBrowser（typeof window !== 'undefined'）下会读 window.performance
  globalThis.window = { performance: { now: () => Date.now() }, electronAPI: { onOrchestratorActivityChanged: () => () => {}, ...electronAPI } }
  context.after(() => {
    if (prevWindow === undefined) delete globalThis.window
    else globalThis.window = prevWindow
    if (prevDocument === undefined) delete globalThis.document
    else globalThis.document = prevDocument
  })
}

function mount(renderHost, lang = 'zh') {
  const renderer = createRenderer({
    createElement: tag => ({ tag, children: [], props: {}, text: '' }),
    createText: text => ({ text, children: [], props: {} }),
    createComment: () => ({ comment: true, children: [], props: {} }),
    setText: (node, text) => { node.text = text },
    setElementText: (node, text) => { node.text = text },
    insert: (child, parent) => {
      if (!parent?.children) return
      child.parent = parent
      const index = parent.children.indexOf(child)
      if (index < 0) parent.children.push(child)
    },
    remove: child => {
      const siblings = child?.parent?.children
      const index = siblings ? siblings.indexOf(child) : -1
      if (index >= 0) siblings.splice(index, 1)
    },
    patchProp: (el, key, _prev, next) => { el.props[key] = next },
    parentNode: node => node?.parent || null,
    nextSibling: () => null,
  })
  const root = { tag: 'root', children: [], props: {} }
  const app = renderer.createApp({ setup: () => () => h('host', null, [renderHost()]) })
  // 面板经 getCurrentInstance().appContext.config.globalProperties.$t 取词并探测语言；
  // lang=null 时不注入桩 $t（由用例自行安装真实 vue-i18n）
  if (lang) app.config.globalProperties.$t = translateWith(locales, lang)
  return { app, root }
}

function collectText(node) {
  if (!node || typeof node !== 'object' || node.comment) return ''
  if (node.text) return node.text
  return (node.children || []).map(collectText).join('')
}

function findAll(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (predicate(node)) out.push(node)
  for (const child of node.children || []) findAll(child, predicate, out)
  return out
}

const classOf = node => String(node.props?.class || '').split(/\s+/)
const withClass = (node, token) => classOf(node).includes(token)
// 同级元素之间以空格拼接（视觉间距由 CSS gap 提供，相邻文本节点本身不带空格）。
// 注意：只有单个文本子节点的元素经 setElementText 直接写 node.text、不产生 children。
const segments = node => (node.text ? node.text : (node.children || []).filter(child => !child.comment).map(collectText).join(' '))
const childText = (node, token) => compact(segments(findAll(node, n => withClass(n, token))[0] || {})).trim()
const barWidth = card => parseFloat(String(findAll(card, node => withClass(node, 'orch-card__progress-bar'))[0].props.style.width))
const compact = text => text.replace(/\s+/g, ' ')

async function flush() {
  await nextTick()
  await new Promise(resolve => setImmediate(resolve))
  await nextTick()
}

function parseToolText(res) {
  return JSON.parse(res.content[0].text)
}

function useOrchestratorFixture(context) {
  const clock = useFakeClock(context)
  const running = new Set()
  const sent = []
  const sessions = {
    claude: [{ chatKey: 'session-eta-worker', title: 'EtaWorker', cliSessionId: 'c-1', filePath: 'D:/proj/c1.jsonl', resumeAllowed: true }],
    codex: [{ chatKey: 'codex-session-eta', title: 'EtaCodex', cliSessionId: 'x-1', filePath: 'D:/proj/x1.jsonl', resumeAllowed: true }],
  }
  const makeDep = provider => ({
    listProjectSessions: async () => sessions[provider] || [],
    runProgrammaticQuery: async (payload) => { sent.push(payload); running.add(payload.sessionId); return 0 },
    getRuntimeState: chatKey => (running.has(chatKey)
      ? { running: true, resultReceived: false, runId: 'run-1', model: 'model-x' }
      : { running: false, resultReceived: true, model: 'model-x' }),
    claimSession: async () => ({ ok: true }),
    abortSession: chatKey => running.delete(chatKey),
    getSessionPreference: async () => ({ model: 'model-x', effort: '' }),
    log: () => {},
  })
  for (const provider of orchestrator.PROVIDERS) orchestrator.registerOrchestratorProvider(provider, makeDep(provider))
  orchestrator._internal.clearOrchestratedTargetsForTest()
  orchestrator._internal.clearDispatchQueuesForTest()
  // 模型控制关闭：estimated_minutes 必须与 model/effort 开关无关，始终可用
  orchestrator._internal.setModelControlEnabledGetterForTest(() => false)
  context.after(() => {
    orchestrator._internal.clearPendingReportsForTest()
    orchestrator._internal.setModelControlEnabledGetterForTest(null)
  })
  return {
    clock,
    sent,
    release: chatKey => running.delete(chatKey),
    targets: orchestrator._internal.getOrchestratedTargetsForTest(),
    store: orchestrator._internal.getEtaCalibrationStoreForTest(),
    ctx: { cwd: 'D:/proj', provider: 'claude', commander: { provider: 'claude', chatKey: 'session-commander' }, allowWrite: true },
  }
}

/** 挂载 OrchestratorPanel：行数据来自 window.electronAPI.orchestratorPanelSnapshot（onMounted 拉取，SSR 不可达）。 */
async function mountPanel(context, { rows = [], chats = [], lang = 'zh', cwd = 'D:/proj' } = {}) {
  const timers = useFakeTimers(context, { timeouts: true })
  stubWindow(context, { orchestratorPanelSnapshot: async () => rows })
  const { component } = loadSfc(ORCH_PANEL, `orch-panel-${lang}`, panelModules)
  const emitted = []
  const { app, root } = mount(() => h(component, {
    cwd, activeChatKey: '', chats, panelActive: true, expanded: true,
    onCount() {}, onRunningCount() {}, onJump() {},
    onEtaSummary: payload => emitted.push(payload),
  }), lang)
  app.mount(root)
  context.after(() => app.unmount())
  await flush()
  return {
    root, emitted, timers,
    cards: () => findAll(root, node => withClass(node, 'orch-card')),
  }
}

const LONG_PROMPT = '跑一轮代码审查，重点看并发安全与边界条件，给出可执行的修复建议。'.repeat(5) // ≥160 字符 → 常规任务默认先验

// ═══════════════════════ 1. orchestratorEta.js 纯函数 ═══════════════════════

test('ETA 采样：秒退 / 超时 / 叫停 / 失败 / 含人工等待的脏样本一律拒绝，合法样本入 10 条环形队列', () => {
  const store = new Map()
  const dirty = [
    { durationMs: 9_999, outcome: 'completed' },
    { durationMs: 45 * 60_000 + 1, outcome: 'completed' },
    { durationMs: 60_000, outcome: 'stopped' },
    { durationMs: 60_000, outcome: 'error' },
    { durationMs: 60_000, outcome: 'failed' },
    { durationMs: 60_000 },
    { durationMs: 60_000, outcome: 'completed', hadUserWait: true },
    { durationMs: NaN, outcome: 'completed' },
    { durationMs: -1, outcome: 'completed' },
    { durationMs: undefined, outcome: 'completed' },
  ]
  for (const sample of dirty) {
    assert.equal(eta.recordCompletedSample(store, { provider: 'p', model: 'm', ...sample }), false, JSON.stringify(sample))
  }
  assert.equal(store.size, 0)
  assert.equal(eta.recordCompletedSample(null, { provider: 'p', model: 'm', durationMs: 60_000, outcome: 'completed' }), false)

  // 边界值 10s 与 45min 均合法
  assert.equal(eta.recordCompletedSample(store, { provider: 'p', model: 'm', durationMs: 10_000, outcome: 'completed', hadUserWait: false }), true)
  assert.equal(eta.recordCompletedSample(store, { provider: 'p', model: 'm', durationMs: 45 * 60_000, outcome: 'completed' }), true)
  assert.deepEqual(store.get('p:m'), [10_000, 45 * 60_000])

  // 环形队列：每桶上限 10 条，只保留最近
  for (let i = 0; i < 20; i++) {
    eta.recordCompletedSample(store, { provider: 'p', model: 'm', durationMs: 20_000 + i, outcome: 'completed' })
  }
  assert.equal(store.get('p:m').length, 10)
  assert.deepEqual(store.get('p:m'), Array.from({ length: 10 }, (_, i) => 20_010 + i))
})

test('截尾中位数：≥5 样本去掉最高、最低各 1 条，两端极值不拉偏', () => {
  assert.equal(eta.computeTrimmedMedianMs([]), 0)
  assert.equal(eta.computeTrimmedMedianMs(null), 0)
  assert.equal(eta.computeTrimmedMedianMs([300]), 300)
  assert.equal(eta.computeTrimmedMedianMs([4, 1, 3, 2]), 2.5)
  const clean = [120_000, 180_000, 240_000, 300_000, 360_000]
  const spiked = [1, 180_000, 240_000, 300_000, 99_999_999]
  assert.equal(eta.computeTrimmedMedianMs(clean), 240_000)
  assert.equal(eta.computeTrimmedMedianMs(spiked), eta.computeTrimmedMedianMs(clean))
})

test('零模型名偏见：任意模型名同输入同输出，只与 provider:model 自身实测融合', () => {
  const store = new Map()
  const names = ['gemini-4-hydrogen', 'GLM-5.4', 'some-flash-lite', 'some-pro-max', 'ultra-heavy-9', '']
  const estimate = (model, provider = 'prov') => eta.estimateTaskEta({ estimatedMinutes: 10, provider, model, store })
  for (const model of names) {
    assert.deepEqual(estimate(model), { estimatedSeconds: 600, minMinutes: 8, maxMinutes: 13, calibratedCount: 0, hasAiPrior: true }, model)
  }
  // 只给 GLM-5.4 自己记一条 20min 完工样本：w=0.2 → 600×0.8 + 1200×0.2 = 720s
  eta.recordCompletedSample(store, { provider: 'prov', model: 'GLM-5.4', durationMs: 20 * 60_000, outcome: 'completed' })
  assert.equal(estimate('GLM-5.4').estimatedSeconds, 720)
  assert.equal(estimate('GLM-5.4').calibratedCount, 1)
  // 模型名大小写归一：同一模型共享自己的样本
  assert.equal(estimate('glm-5.4').estimatedSeconds, 720)
  // 其他模型——名字再"像快"或"像慢"——完全不受影响
  for (const model of names.filter(name => name !== 'GLM-5.4')) {
    assert.equal(estimate(model).estimatedSeconds, 600, model)
    assert.equal(estimate(model).calibratedCount, 0, model)
  }
  // 不同 provider 不共享样本
  assert.equal(estimate('GLM-5.4', 'other').estimatedSeconds, 600)
})

test('融合权重：1 单 20%、2 单 40%、3 单起封顶 60%', () => {
  const store = new Map()
  const estimateSeconds = () => eta.estimateTaskEta({ estimatedMinutes: 10, provider: 'p', model: 'm', store }).estimatedSeconds
  const push = () => eta.recordCompletedSample(store, { provider: 'p', model: 'm', durationMs: 30 * 60_000, outcome: 'completed' })
  assert.equal(estimateSeconds(), 600, '无样本 = 先验本身')
  push()
  assert.equal(estimateSeconds(), 840, '600×0.8 + 1800×0.2')
  push()
  assert.equal(estimateSeconds(), 1080, '600×0.6 + 1800×0.4')
  push()
  assert.equal(estimateSeconds(), 1320, '600×0.4 + 1800×0.6')
  for (let i = 0; i < 5; i++) push()
  assert.equal(estimateSeconds(), 1320, '权重封顶 60%')
})

test('未填 estimated_minutes 的温和默认先验；合法入参夹紧 1~60 分钟并输出宽松区间', () => {
  const estimate = options => eta.estimateTaskEta(options)
  for (const prompt of ['npm test', 'npm run test:e2e -- --headless', 'electron-builder --win', '执行 build.prod 流程', '跑一遍全量门禁', '正式版打包']) {
    assert.deepEqual(estimate({ prompt }), { estimatedSeconds: 480, minMinutes: 6, maxMinutes: 10, calibratedCount: 0, hasAiPrior: false }, prompt)
  }
  assert.equal(estimate({ prompt: 'x'.repeat(159) }).estimatedSeconds, 120, '短指令（<160 字符）2m')
  assert.equal(estimate({ prompt: 'x'.repeat(160) }).estimatedSeconds, 240, '常规任务 4m')
  assert.equal(estimate({ prompt: '把登录页的按钮改成蓝色，顺便对齐一下间距即可' }).estimatedSeconds, 120)

  assert.deepEqual(estimate({ estimatedMinutes: 0.5, prompt: 'x'.repeat(500) }), { estimatedSeconds: 60, minMinutes: 1, maxMinutes: 2, calibratedCount: 0, hasAiPrior: true })
  assert.deepEqual(estimate({ estimatedMinutes: 90 }), { estimatedSeconds: 3600, minMinutes: 48, maxMinutes: 75, calibratedCount: 0, hasAiPrior: true })
  assert.equal(estimate({ estimatedMinutes: '7' }).estimatedSeconds, 420)
  for (const invalid of [0, -5, NaN, '', null, undefined, {}]) {
    const result = estimate({ estimatedMinutes: invalid, prompt: '常规任务' })
    assert.equal(result.hasAiPrior, false, `非法入参 ${String(invalid)} 回落默认先验`)
    assert.equal(result.estimatedSeconds, 120, '回落默认先验（短指令 2m），而不是把非法值当成 0 分钟')
  }
})

test('并行剩余时间汇总：取各会话剩余最大值、至少 1 分钟、全部超出即 overtime', () => {
  const row = (runStartedAt, eta, running = true) => ({ running, runStartedAt, eta })
  // A 已跑 100s / 上限 5min → 剩 200s；B 已跑 10s / 上限 2min → 剩 110s → 取 200s → 向上取整 4m
  assert.deepEqual(eta.computeRemainingSummary([
    row(NOW - 100_000, { estimatedSeconds: 240, maxMinutes: 5 }),
    row(NOW - 10_000, { estimatedSeconds: 96, maxMinutes: 2 }),
  ], NOW), { estimatedCount: 2, remainingMinutes: 4, overtime: false })
  // 至少 1 分钟
  assert.deepEqual(eta.computeRemainingSummary([row(NOW - 299_500, { estimatedSeconds: 240, maxMinutes: 5 })], NOW),
    { estimatedCount: 1, remainingMinutes: 1, overtime: false })
  // 部分会话超出不算整体超时
  assert.deepEqual(eta.computeRemainingSummary([
    row(NOW - 301_000, { estimatedSeconds: 240, maxMinutes: 5 }),
    row(NOW - 60_000, { estimatedSeconds: 240, maxMinutes: 5 }),
  ], NOW), { estimatedCount: 2, remainingMinutes: 4, overtime: false })
  // 全部超出
  assert.deepEqual(eta.computeRemainingSummary([
    row(NOW - 301_000, { estimatedSeconds: 240, maxMinutes: 5 }),
    row(NOW - 121_000, { estimatedSeconds: 96, maxMinutes: 2 }),
  ], NOW), { estimatedCount: 2, remainingMinutes: 0, overtime: true })
  // 不满足条件的行不计入
  assert.deepEqual(eta.computeRemainingSummary([
    row(NOW - 100_000, { estimatedSeconds: 240, maxMinutes: 5 }, false),
    row(0, { estimatedSeconds: 240, maxMinutes: 5 }),
    row(NOW - 100_000, null),
    row(NOW - 100_000, { estimatedSeconds: 0, maxMinutes: 5 }),
    row(NOW - 100_000, { estimatedSeconds: 240 }),
  ], NOW), { estimatedCount: 0, remainingMinutes: 0, overtime: false })
  assert.deepEqual(eta.computeRemainingSummary([], NOW), { estimatedCount: 0, remainingMinutes: 0, overtime: false })
  assert.deepEqual(eta.computeRemainingSummary(null, NOW), { estimatedCount: 0, remainingMinutes: 0, overtime: false })
})

test('orchestratorEta.js：≤80 行、纯函数零 require / 零磁盘写入、零模型名规则', () => {
  const source = read('packages/agent/electron/shared/orchestratorEta.js')
  assert.ok(source.trimEnd().split(/\r?\n/).length <= 80, '模块须控制在 80 行以内')
  assert.doesNotMatch(source, /\brequire\(|writeFile|appendFile|createWriteStream|node:fs|localStorage/)
  assert.doesNotMatch(source, /\b(flash|mini|lite|opus|sonnet|haiku|gpt|gemini|glm|deepseek|claude|codex)\b/i)
  assert.match(source, /module\.exports = \{ recordCompletedSample, computeTrimmedMedianMs, estimateTaskEta, computeRemainingSummary \}/)
})

// ═══════════════════════ 2. orchestrator.js 接线 ═══════════════════════

test('orchestrate_send 新增可选 estimated_minutes：1~60 可选、不进 required、不污染描述契约与系统提示词', () => {
  const spec = orchestrator._internal.buildToolSpecs().find(tool => tool.name === 'orchestrate_send')
  const shape = spec.inputSchema.estimated_minutes
  assert.ok(shape, 'estimated_minutes 必须出现在 inputSchema')
  assert.equal(shape.safeParse(5).success, true)
  assert.equal(shape.safeParse(undefined).success, true, '可选')
  assert.equal(shape.safeParse(0).success, false)
  assert.equal(shape.safeParse(61).success, false)
  assert.match(shape.description, /预估完成分钟数/)

  const listed = orchestrator.describeOrchestratorTools(true).find(tool => tool.name === 'orchestrate_send')
  const { $schema, ...etaSchema } = listed.inputSchema.properties.estimated_minutes
  assert.equal($schema, 'https://json-schema.org/draft/2020-12/schema', '沿用既有 zod → JSON Schema 通道')
  assert.deepEqual(etaSchema, {
    description: '可选：预估完成分钟数（1-60），仅作界面进度参考', type: 'number', minimum: 1, maximum: 60,
  })
  assert.equal(listed.inputSchema.required.includes('estimated_minutes'), false)
  // 只加参数：工具描述与系统提示词原样（不污染既有描述契约）
  assert.doesNotMatch(spec.description, /estimated_minutes/)
  assert.doesNotMatch(orchestrator.buildOrchestratorInstructions({ allowWrite: true }), /estimated_minutes/)
  for (const tool of orchestrator.describeOrchestratorTools(true)) {
    if (tool.name !== 'orchestrate_send') assert.equal('estimated_minutes' in tool.inputSchema.properties, false, tool.name)
  }
})

test('派发即登记运行起点 / ETA / 实际模型：toolSend 返回轻量 eta，快照行带 runStartedAt（含跨 provider 子会话）', async (context) => {
  const fx = useOrchestratorFixture(context)
  const startedAt = fx.clock.now
  const res = parseToolText(await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: 'EtaWorker', prompt: '重构登录模块并补齐单元测试', estimated_minutes: 5,
  }, fx.ctx))
  // 既有返回字段原样保留，仅新增 eta
  assert.equal(res.sent, true)
  assert.equal(res.provider, 'claude')
  assert.equal(res.target.title, 'EtaWorker')
  assert.match(res.hint, /指令已注入/)
  assert.deepEqual(res.eta, { minMinutes: 4, maxMinutes: 7, calibrated: false })
  assert.equal('estimatedSeconds' in res.eta, false, '不向模型暴露假精确的秒级')

  const entry = fx.targets.get('session-eta-worker')
  assert.equal(entry.runStartedAt, startedAt)
  assert.deepEqual(entry.eta, { estimatedSeconds: 300, minMinutes: 4, maxMinutes: 7, calibratedCount: 0, hasAiPrior: true })
  assert.equal(entry.activeModel, 'model-x')

  // 跨 provider 子会话（codex）：同样有运行耗时起点（修复跨 provider 行无起点的历史 Bug）
  const codexRes = parseToolText(await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    provider: 'codex', session: 'EtaCodex', prompt: LONG_PROMPT,
  }, fx.ctx))
  assert.equal(codexRes.sent, true)
  assert.deepEqual(codexRes.eta, { minMinutes: 3, maxMinutes: 5, calibrated: false }, '未传 estimated_minutes → 常规任务默认 4m')
  assert.equal(fx.targets.get('codex-session-eta').eta.hasAiPrior, false)

  const rows = await orchestrator.getOrchestratorPanelSnapshot('D:/proj')
  const claudeRow = rows.find(row => row.chatKey === 'session-eta-worker')
  const codexRow = rows.find(row => row.chatKey === 'codex-session-eta')
  assert.equal(claudeRow.running, true)
  assert.equal(claudeRow.runStartedAt, startedAt)
  assert.equal(claudeRow.eta.estimatedSeconds, 300)
  assert.equal(claudeRow.lastDurationMs, 0)
  assert.equal(codexRow.provider, 'codex')
  assert.equal(codexRow.runStartedAt, fx.clock.now)
  assert.ok(codexRow.eta && codexRow.eta.estimatedSeconds > 0)
})

test('正常完成：记录 lastDurationMs、清起点，并以同 provider:model 记入纯内存校准表影响下一次预期', async (context) => {
  const fx = useOrchestratorFixture(context)
  await orchestrator.dispatchOrchestratorTool('orchestrate_send', { session: 'EtaWorker', prompt: '任务一', estimated_minutes: 5 }, fx.ctx)
  const startedAt = fx.targets.get('session-eta-worker').runStartedAt

  fx.clock.now = startedAt + 10 * 60_000
  fx.release('session-eta-worker')
  orchestrator.notifyOrchestratorTurnDone({ sessionId: 'session-eta-worker', reason: 'completed' })

  const entry = fx.targets.get('session-eta-worker')
  assert.equal(entry.runStartedAt, 0, '收尾后清起点')
  assert.equal(entry.lastDurationMs, 600_000)
  assert.deepEqual(fx.store.get('claude:model-x'), [600_000], '正常完工样本记入同模型校准桶')

  // 先验 5m + 实测 10m（1 单权重 20%）→ 300×0.8 + 600×0.2 = 360s → 区间 4~8m
  const calibrated = orchestrator._internal.estimateTaskEtaForTest({ estimatedMinutes: 5, provider: 'claude', model: 'MODEL-X' })
  assert.equal(calibrated.estimatedSeconds, 360)
  assert.equal(calibrated.calibratedCount, 1)
  const idleRows = await orchestrator.getOrchestratorPanelSnapshot('D:/proj')
  assert.equal(idleRows.find(row => row.chatKey === 'session-eta-worker').lastDurationMs, 600_000)

  // 再派一次：返回 eta 标注已校准，区间随之放宽
  const again = parseToolText(await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: 'EtaWorker', prompt: '任务二', estimated_minutes: 5,
  }, fx.ctx))
  assert.deepEqual(again.eta, { minMinutes: 4, maxMinutes: 8, calibrated: true })
})

test('编排叫停 / 失败：记上轮耗时但不进校准样本；迟到的 done 回调幂等', async (context) => {
  const fx = useOrchestratorFixture(context)
  await orchestrator.dispatchOrchestratorTool('orchestrate_send', { session: 'EtaWorker', prompt: '任务一', estimated_minutes: 4 }, fx.ctx)
  fx.clock.now += 90_000
  const stopped = parseToolText(await orchestrator.dispatchOrchestratorTool('orchestrate_stop', { session: 'EtaWorker' }, fx.ctx))
  assert.equal(stopped.stopped, true)
  let entry = fx.targets.get('session-eta-worker')
  assert.equal(entry.runStartedAt, 0)
  assert.equal(entry.lastDurationMs, 90_000)
  assert.equal(fx.store.size, 0, '叫停不污染校准表')

  // 底层随后补发的 aborted done：不重复结算、不入样本
  orchestrator.notifyOrchestratorTurnDone({ sessionId: 'session-eta-worker', reason: 'aborted' })
  entry = fx.targets.get('session-eta-worker')
  assert.equal(entry.lastDurationMs, 90_000)
  assert.equal(fx.store.size, 0)

  // failed 同理
  fx.clock.now += 1000
  await orchestrator.dispatchOrchestratorTool('orchestrate_send', { session: 'EtaWorker', prompt: '任务二' }, fx.ctx)
  fx.clock.now += 60_000
  fx.release('session-eta-worker')
  orchestrator.notifyOrchestratorTurnDone({ sessionId: 'session-eta-worker', reason: 'failed' })
  entry = fx.targets.get('session-eta-worker')
  assert.equal(entry.runStartedAt, 0)
  assert.equal(entry.lastDurationMs, 60_000)
  assert.equal(fx.store.size, 0, '失败回合不进校准表')
})

test('排队派发：入队不动本轮计时，出队真正启动才登记新的起点与 ETA', async (context) => {
  const fx = useOrchestratorFixture(context)
  const firstStartedAt = fx.clock.now
  await orchestrator.dispatchOrchestratorTool('orchestrate_send', { session: 'EtaWorker', prompt: '第一轮任务', estimated_minutes: 2 }, fx.ctx)

  fx.clock.now += 30_000
  const queued = parseToolText(await orchestrator.dispatchOrchestratorTool('orchestrate_send', {
    session: 'EtaWorker', prompt: '排队任务', estimated_minutes: 3, when_busy: 'queue',
  }, fx.ctx))
  assert.equal(queued.queued, true)
  assert.equal('eta' in queued, false, '尚未开跑不报预期')
  let entry = fx.targets.get('session-eta-worker')
  assert.equal(entry.runStartedAt, firstStartedAt, '运行中排队再次登记不得抹掉本轮起点')
  assert.equal(entry.eta.estimatedSeconds, 120)
  assert.equal(orchestrator._internal.getDispatchQueuesForTest().get('session-eta-worker')[0].estimatedMinutes, 3)

  // 第一轮结束 → 出队真正启动：以出队时刻为新起点，ETA 取入队时保留的 estimated_minutes
  fx.clock.now += 60_000
  fx.release('session-eta-worker')
  await orchestrator._internal.drainDispatchQueue('session-eta-worker')
  entry = fx.targets.get('session-eta-worker')
  assert.equal(fx.sent.at(-1).prompt, '排队任务')
  assert.equal(entry.runStartedAt, fx.clock.now)
  assert.deepEqual(entry.eta, { estimatedSeconds: 180, minMinutes: 2, maxMinutes: 4, calibratedCount: 0, hasAiPrior: true })
})

test('快照兜底收尾：done 回调缺失时宽限期后结算；宽限期内到达的真实结局优先', async (context) => {
  const fx = useOrchestratorFixture(context)
  const grace = orchestrator._internal.ORCH_RUN_SETTLE_GRACE_MS
  await orchestrator.dispatchOrchestratorTool('orchestrate_send', { session: 'EtaWorker', prompt: '任务一' }, fx.ctx)
  const startedAt = fx.targets.get('session-eta-worker').runStartedAt

  // AGENT_DONE 未触发（崩溃 / 未接线）：首次观察到空闲只打时间戳，不结算
  fx.clock.now = startedAt + 5 * 60_000
  fx.release('session-eta-worker')
  let rows = await orchestrator.getOrchestratorPanelSnapshot('D:/proj')
  assert.equal(rows.find(row => row.chatKey === 'session-eta-worker').lastDurationMs, 0)
  assert.equal(fx.targets.get('session-eta-worker').runStartedAt, startedAt)

  // 持续空闲超过宽限期 → 按正常完成结算
  fx.clock.now += grace
  rows = await orchestrator.getOrchestratorPanelSnapshot('D:/proj')
  assert.equal(rows.find(row => row.chatKey === 'session-eta-worker').lastDurationMs, 300_000)
  assert.equal(fx.targets.get('session-eta-worker').runStartedAt, 0)
  assert.equal(fx.store.get('claude:model-x').length, 1)

  // 宽限期内 done(aborted) 到达 → 按叫停收尾，不新增样本
  await orchestrator.dispatchOrchestratorTool('orchestrate_send', { session: 'EtaWorker', prompt: '任务二' }, fx.ctx)
  fx.clock.now += 120_000
  fx.release('session-eta-worker')
  await orchestrator.getOrchestratorPanelSnapshot('D:/proj')
  orchestrator.notifyOrchestratorTurnDone({ sessionId: 'session-eta-worker', reason: 'aborted' })
  assert.equal(fx.targets.get('session-eta-worker').lastDurationMs, 120_000)
  assert.equal(fx.store.get('claude:model-x').length, 1, '人工叫停不进样本')
})

test('clearOrchestratedTargetsForTest 一并清空纯内存校准表；ETA 接线零持久化、零模型名规则', async (context) => {
  const fx = useOrchestratorFixture(context)
  await orchestrator.dispatchOrchestratorTool('orchestrate_send', { session: 'EtaWorker', prompt: '任务一' }, fx.ctx)
  fx.clock.now += 60_000
  fx.release('session-eta-worker')
  orchestrator.notifyOrchestratorTurnDone({ sessionId: 'session-eta-worker', reason: 'completed' })
  assert.equal(fx.store.size, 1)
  orchestrator._internal.clearOrchestratedTargetsForTest()
  assert.equal(fx.store.size, 0, '测试重置函数同步清空校准内存表')

  const source = read('packages/agent/electron/shared/orchestrator.js')
  // 只扫 ETA 接线段（其后是既有的模型档位别名 / 完成推送逻辑，与本任务无关）
  const start = source.indexOf('const etaCalibrationStore = new Map()')
  const end = source.indexOf('// —— 完成推送（beta.33）')
  assert.ok(start > 0 && end > start)
  const wiring = source.slice(start, end)
  assert.doesNotMatch(wiring, /writeFile|appendFile|persistDb|node:fs/)
  assert.doesNotMatch(wiring, /\b(flash|mini|lite|opus|sonnet|haiku|gpt|gemini|glm|deepseek)\b/i)
  assert.match(source, /require\('\.\/orchestratorEta'\)/)
})

// ═══════════════════════ 3. 对话流派发卡片 ═══════════════════════

test('orchestratorCard：etaInfo 优先取返回的 eta 区间，未返回时按入参 estimated_minutes 给单点，皆无则不渲染', () => {
  const { normalizeOrchestratorCard } = orchestratorCardModule
  const sendMsg = (args, toolResultContent, extra = {}) => ({
    id: 'send-1', role: 'tool', toolName: 'mcp__mindcraft-orchestrator__orchestrate_send', args, text: JSON.stringify(args),
    status: toolResultContent === undefined ? 'running' : 'done',
    ...(toolResultContent === undefined ? {} : { toolResultContent }), ...extra,
  })

  // 尚未返回结果，入参 estimated_minutes: 5 → 先显示 ~5m
  const pending = normalizeOrchestratorCard(sendMsg({ session: 'w', prompt: '任务', estimated_minutes: 5 }))
  assert.deepEqual(pending.etaInfo, { minMinutes: 5, maxMinutes: 5, label: '~5m', calibrated: false, source: 'args' })

  // 返回结果带 eta → 以融合后的区间为准
  const doneMsg = sendMsg({ session: 'w', prompt: '任务', estimated_minutes: 5 },
    JSON.stringify({ sent: true, target: { title: 'w', chatKeyTail: 'abcd1234' }, eta: { minMinutes: 3, maxMinutes: 5, calibrated: true } }))
  const done = normalizeOrchestratorCard(doneMsg)
  assert.deepEqual(done.etaInfo, { minMinutes: 3, maxMinutes: 5, label: '~3-5m', calibrated: true, source: 'result' })

  // 签名缓存：同一 msg 引用复用同一张卡；结果到达（msg 变化）后重新归一化
  assert.equal(normalizeOrchestratorCard(doneMsg), done)
  const live = sendMsg({ session: 'w', prompt: '任务', estimated_minutes: 8 })
  const liveCard = normalizeOrchestratorCard(live)
  assert.equal(normalizeOrchestratorCard(live), liveCard)
  live.toolResultContent = JSON.stringify({ sent: true, eta: { minMinutes: 6, maxMinutes: 10 } })
  const updated = normalizeOrchestratorCard(live)
  assert.notEqual(updated, liveCard)
  assert.deepEqual(updated.etaInfo, { minMinutes: 6, maxMinutes: 10, label: '~6-10m', calibrated: false, source: 'result' })

  // 两者皆无 / 出错 / 排队未开跑且无入参：不编造预期
  assert.equal(normalizeOrchestratorCard(sendMsg({ session: 'w', prompt: '任务' }, JSON.stringify({ sent: true }))).etaInfo, null)
  assert.equal(normalizeOrchestratorCard(sendMsg({ session: 'w', prompt: '任务' }, '参数缺失', { isError: true })).etaInfo, null)
  assert.equal(normalizeOrchestratorCard(sendMsg({ session: 'w', prompt: '任务' }, JSON.stringify({ error: 'busy', candidates: [] }))).etaInfo, null)
  assert.equal(normalizeOrchestratorCard(sendMsg({ session: 'w', prompt: '任务', estimated_minutes: 0 })).etaInfo, null)
  // 结果缺 minMinutes（畸形 eta）→ 回落入参单点
  assert.deepEqual(normalizeOrchestratorCard(sendMsg({ session: 'w', prompt: '任务', estimated_minutes: 6 }, JSON.stringify({ sent: true, eta: { maxMinutes: 9 } }))).etaInfo,
    { minMinutes: 6, maxMinutes: 6, label: '~6m', calibrated: false, source: 'args' })
})

test('ToolOrchestrator Header：modelInfo 胶囊之后渲染时钟 ETA 胶囊，中英文完整无裸 key', async () => {
  const checked = checkTemplate(TOOL_ORCH, 'tool-orchestrator-eta-tpl')
  checkStyle(checked.descriptor, checked.descriptor.filename, 'tool-orchestrator-eta-style')
  const { component } = loadSfc(TOOL_ORCH, 'tool-orchestrator-eta-ssr', {
    './orchestratorCard.mjs': orchestratorCardModule,
    '../../../render.js': { renderContent, sliceMarkdownAtSafeBoundary },
    '../../../composables/useRichMarkdownEnhancer.js': { useRichMarkdownEnhancer: () => ({}) },
  })
  const header = async (msg, lang) => renderComponent(component, { msg, part: 'header' }, { locales, lang })
  const base = { id: 's1', role: 'tool', toolName: 'mcp__mindcraft-orchestrator__orchestrate_send' }
  const applied = { applied: { model: 'some-model-9', effort: 'high' } }

  // 入参先验单点（结果未回）
  const pendingZh = await header({
    ...base, status: 'running', args: { session: 'w', prompt: '任务', estimated_minutes: 5 },
    text: '{"session":"w","prompt":"任务","estimated_minutes":5}',
  }, 'zh')
  assert.match(pendingZh, /class="orch-eta-pill"/)
  assert.match(textOf(pendingZh), /~5m/)
  assert.match(pendingZh, /width="11" height="11"/, '11×11 线性时钟图标')
  assert.match(pendingZh, /title="预期作业时间参考"/)

  // 返回的融合区间 + 已校准 + 位于 modelInfo 胶囊之后
  const calibratedMsg = {
    ...base, status: 'done', args: { session: 'w', prompt: '任务', model: 'some-model-9', effort: 'high' },
    toolResultContent: JSON.stringify({ sent: true, ...applied, eta: { minMinutes: 3, maxMinutes: 5, calibrated: true } }),
  }
  const calibratedZh = await header(calibratedMsg, 'zh')
  assert.match(calibratedZh, /class="orch-eta-pill is-calibrated"/)
  assert.match(textOf(calibratedZh), /~3-5m/)
  assert.ok(calibratedZh.indexOf('orch-model-pill') < calibratedZh.indexOf('orch-eta-pill'), 'ETA 胶囊紧随 modelInfo 胶囊')
  assert.match(calibratedZh, /title="已结合近期同模型实测耗时校准"/)
  const calibratedEn = await header(calibratedMsg, 'en')
  assert.match(textOf(calibratedEn), /~3-5m/)
  assert.match(calibratedEn, /title="Calibrated with recent measured runs of the same model"/)
  assert.doesNotMatch(textOf(calibratedEn), /orchestratorCard\./)

  // 无预期不渲染
  const none = await header({ ...base, status: 'done', args: { session: 'w', prompt: '任务' }, toolResultContent: JSON.stringify({ sent: true }) }, 'zh')
  assert.doesNotMatch(none, /orch-eta-pill/)
})

// ═══════════════════════ 4. OrchestratorPanel 指挥舱微卡片 ═══════════════════════

const makeRows = (now = NOW) => [
  // 跨 provider / 跨项目行：本地无 chat，耗时起点只能来自快照 runStartedAt
  { provider: 'antigravity', chatKey: 'antigravity-session-run', title: '并行 Worker A', running: true, cwd: 'D:/other', projectName: 'other', runStartedAt: now - 138_000, eta: { estimatedSeconds: 240, minMinutes: 3, maxMinutes: 5, calibratedCount: 2 }, lastDurationMs: 0, model: 'gemini-4-carbon', effort: 'high', lastPrompt: '重构登录模块' },
  // 超出预估上限：琥珀色提示 + 定格 96%
  { provider: 'codebuddy', chatKey: 'codebuddy-session-over', title: '超时 Worker B', running: true, cwd: 'D:/proj', runStartedAt: now - 8 * 60_000, eta: { estimatedSeconds: 240, minMinutes: 3, maxMinutes: 5, calibratedCount: 0 }, lastDurationMs: 0 },
  // 阻尼第二段：已过预估计、未到上限 → 78 + 16×(30/60) = 86%
  { provider: 'codex', chatKey: 'codex-session-mid', title: '中段 Worker C', running: true, cwd: 'D:/proj', runStartedAt: now - 270_000, eta: { estimatedSeconds: 240, minMinutes: 3, maxMinutes: 5, calibratedCount: 0 }, lastDurationMs: 0 },
  // 空闲 + 上轮耗时
  { provider: 'claude', chatKey: 'session-idle', title: '空闲 Worker D', running: false, cwd: 'D:/proj', runStartedAt: 0, eta: null, lastDurationMs: 75_000, model: 'claude-sonnet-4-6', effort: '' },
  // 运行中但无可信预期：不渲染预期胶囊与进度轨
  { provider: 'claude', chatKey: 'session-noeta', title: '无预期 Worker E', running: true, cwd: 'D:/proj', runStartedAt: now - 5_000, eta: null, lastDurationMs: 0 },
]

test('OrchestratorPanel：三层微卡片、跨智能体实时耗时、预期区间 / 超出预估、上轮耗时与 3px 渐进进度轨（中文）', async (context) => {
  useFakeClock(context)
  const checked = checkTemplate(ORCH_PANEL, 'orch-panel-mc-tpl')
  checkStyle(checked.descriptor, checked.descriptor.filename, 'orch-panel-mc-style')
  const { root, cards, emitted } = await mountPanel(context, { rows: makeRows(), lang: 'zh' })

  assert.equal(cards().length, 5)
  const [cardA, cardB, cardC, cardD, cardE] = cards()
  const whole = compact(collectText(root))

  // 第一层：身份 + 图标化操作栏
  const badgeOf = card => findAll(card, node => withClass(node, 'orch-card__provider'))[0]
  assert.ok(collectText(badgeOf(cardA)).trim().length > 0, 'Provider 徽章来自注册表简称')
  assert.equal(findAll(badgeOf(cardA), node => withClass(node, 'orch-card__brand-dot')).length, 1, '徽章带品牌色微圆点')
  assert.ok(classOf(badgeOf(cardA)).includes('is-antigravity'))
  assert.ok(classOf(badgeOf(cardB)).includes('is-codebuddy'))
  assert.ok(classOf(badgeOf(cardD)).includes('is-claude'))
  assert.equal(badgeOf(cardA).props.title, 'antigravity')
  assert.match(collectText(cardA), /other/, '跨项目标签')
  assert.match(collectText(cardA), /gemini-4-carbon/)
  assert.ok(classOf(findAll(cardA, node => withClass(node, 'orch-card__actions'))[0]).includes('orch-card__actions'))
  // 运行中：停止常显、无追派；空闲：追派 / 改名 / 删除 hover 显示
  const buttonsOf = card => findAll(card, node => node.tag === 'button')
  assert.ok(buttonsOf(cardA).some(node => withClass(node, 'is-danger')))
  assert.equal(buttonsOf(cardA).some(node => node.props.title === '派任务'), false)
  assert.ok(buttonsOf(cardD).some(node => node.props.title === '派任务'))
  assert.ok(buttonsOf(cardD).some(node => node.props.title === '重命名'))
  const deleteButton = buttonsOf(cardD).find(node => node.props.title === '删除会话（含底层 transcript，不可恢复）')
  assert.ok(deleteButton)
  assert.equal(collectText(deleteButton), '×')
  deleteButton.props.onClick()
  await nextTick()
  assert.equal(buttonsOf(cardD).find(node => withClass(node, 'is-armed')).props.title, '确认删除？', '两步确认：第一击武装')

  // 第二层：耗时 + 预期 + 进度轨
  assert.match(compact(collectText(cardA)), /运行中\s*2m 18s/, '跨 provider 行凭 runStartedAt 实时跳秒')
  assert.equal(childText(cardA, 'orch-card__eta'), '预计 ~3-5m')
  assert.equal(findAll(cardA, node => withClass(node, 'orch-card__eta'))[0].props.title, '已结合近期同模型实测耗时校准')
  assert.match(compact(collectText(cardB)), /运行中\s*8m 00s/)
  assert.equal(childText(cardB, 'orch-card__eta'), '已超出预估 · 仍在执行')
  assert.ok(classOf(findAll(cardB, node => withClass(node, 'orch-card__eta'))[0]).includes('is-overtime'))
  assert.ok(classOf(cardB).includes('is-overtime'))
  assert.equal(childText(cardD, 'orch-card__status'), '✓ 上轮耗时 1m 15s')
  assert.equal(findAll(cardD, node => withClass(node, 'orch-card__eta')).length, 0, '空闲行不显示预期')

  const trackOf = card => findAll(card, node => withClass(node, 'orch-card__progress-track'))
  assert.equal(trackOf(cardA)[0].props['aria-valuenow'], 64, '阻尼段：138s / 240s → 78×(1−0.425²) ≈ 64%')
  assert.equal(trackOf(cardC)[0].props['aria-valuenow'], 86, '预估→上限段：78 + 16×(30/60) = 86%')
  assert.equal(trackOf(cardB)[0].props['aria-valuenow'], 96, '超时定格 96%')
  assert.ok(classOf(trackOf(cardB)[0]).includes('is-overtime'))
  assert.ok(barWidth(cardA) > 63.9 && barWidth(cardA) < 64.0, `阻尼段宽度与 aria-valuenow 同源：${barWidth(cardA)}%`)
  assert.equal(trackOf(cardD).length + trackOf(cardE).length, 0, '无 eta 的运行行 / 空闲行不渲染进度轨')
  assert.equal(findAll(cardE, node => withClass(node, 'orch-card__eta')).length, 0)

  // 第三层：动作微视窗
  assert.match(collectText(cardA), /重构登录模块/)

  // 文案完整、无裸 key；整体剩余预期经 @eta-summary 上抛
  assert.doesNotMatch(whole, /agent\.orchPanel|common\.cancel/)
  assert.ok(whole.includes('暂无编排活动') === false)
  assert.deepEqual(emitted.at(-1), { text: '预计还需 ~3m', remainingMinutes: 3, overtime: false, estimatedCount: 3 })
})

test('OrchestratorPanel：秒级 tick 驱动耗时 / 进度推进，本地 thinkingStart 优先作耗时显示起点', async (context) => {
  const clock = useFakeClock(context)
  const chats = [{ sessionId: 'antigravity-session-run', thinking: true, _thinkingStart: clock.now - 65_000, messages: [{ role: 'assistant', text: '正在分析调用链…' }] }]
  const { root, cards, timers } = await mountPanel(context, { rows: makeRows(), lang: 'zh', chats })

  // 耗时显示优先本地 thinkingStart（1m 05s），预期 / 进度仍锚定派发起点（64%）
  assert.match(compact(collectText(cards()[0])), /运行中\s*1m 05s/)
  assert.equal(findAll(cards()[0], node => withClass(node, 'orch-card__progress-track'))[0].props['aria-valuenow'], 64)
  assert.match(collectText(cards()[0]), /正在分析调用链/, '本地流式动作摘要优先于 lastPrompt')

  // 1s tick：耗时与进度平滑推进（零循环动画，由 tick 驱动）
  assert.equal(timers.intervals.size, 2, '3s 轮询 + 1s tick')
  clock.now += 1_000
  timers.tickAll()
  await flush()
  assert.match(compact(collectText(cards()[0])), /运行中\s*1m 06s/)
  assert.ok(barWidth(cards()[0]) > 64.1 && barWidth(cards()[0]) < 64.2, `阻尼段约 0.27%/s：宽度确实推进到 ${barWidth(cards()[0])}%`)
  assert.match(collectText(root), /运行中\s*2m 19s|运行中\s*8m 01s/, '其余行同步跳秒')
})

test('OrchestratorPanel：英文文案完整、无裸 key', async (context) => {
  useFakeClock(context)
  const { cards, emitted } = await mountPanel(context, { rows: makeRows(), lang: 'en' })
  const [cardA, cardB] = cards()
  const cardD = cards()[3] // 第 4 张卡才是空闲行
  assert.match(compact(collectText(cardA)), /Running\s*2m 18s/)
  assert.equal(childText(cardA, 'orch-card__eta'), 'Est. ~3-5m')
  assert.equal(findAll(cardA, node => withClass(node, 'orch-card__eta'))[0].props.title, 'Calibrated with recent measured runs of the same model')
  assert.equal(childText(cardB, 'orch-card__eta'), 'Past estimate · still running')
  assert.equal(childText(cardD, 'orch-card__status'), '✓ Last run 1m 15s')
  assert.doesNotMatch(compact(collectText(cards()[3])), /agent\.orchPanel/)
  assert.equal(emitted.at(-1).text, 'Est. ~3m left')
})

test('OrchestratorPanel 在真实 vue-i18n 下：词条未合入走双语兜底且零缺失告警，合入后以语言包为准', async (context) => {
  useFakeClock(context)
  useFakeTimers(context, { timeouts: true })
  stubWindow(context, { orchestratorPanelSnapshot: async () => makeRows() })
  const warnings = []
  context.mock.method(console, 'warn', (...args) => warnings.push(args.map(String).join(' ')))
  // 与 src/i18n.js 同配置：legacy:false、locale 码 zh/en、fallbackLocale zh
  const { createI18n } = require('vue-i18n')
  const withKeys = (dict, extra) => ({ ...dict, agent: { ...dict.agent, ...extra } })
  // 语言包合入后的样例词条：刻意与组件内兜底文案不同，证明"语言包优先"；并覆盖带 ~ 与命名插值的写法
  const messages = {
    zh: withKeys(locales.zh, {
      orchPanelEta: '预计 ~{range}m', orchPanelEtaOvertime: '超出预估啦', orchPanelLastDuration: '上轮跑了 {duration}',
      orchPanelEtaSummary: '还需 ~{n}m', orchPanelEtaTitleCalibrated: '已按同模型实测校准', orchPanelEtaTitle: '作业时间参考',
    }),
    en: withKeys(locales.en, {
      orchPanelEta: 'Est. ~{range} minutes', orchPanelEtaOvertime: 'Past the estimate', orchPanelLastDuration: 'Last run took {duration}',
      orchPanelEtaSummary: '~{n}m left', orchPanelEtaTitleCalibrated: 'Calibrated by same-model runs', orchPanelEtaTitle: 'Job time reference',
    }),
  }
  const run = async (lang, dict) => {
    const { component } = loadSfc(ORCH_PANEL, `orch-panel-i18n-${dict ? 'merged' : 'raw'}`, panelModules)
    const emitted = []
    const { app, root } = mount(() => h(component, {
      cwd: 'D:/proj', activeChatKey: '', chats: [], panelActive: true, expanded: true,
      onCount() {}, onRunningCount() {}, onJump() {}, onEtaSummary: payload => emitted.push(payload),
    }), null)
    app.use(createI18n({ legacy: false, locale: lang, fallbackLocale: 'zh', messages: dict || { zh: locales.zh, en: locales.en }, missingWarn: false, fallbackWarn: false }))
    app.mount(root)
    await flush()
    const cards = findAll(root, node => withClass(node, 'orch-card'))
    const out = {
      whole: compact(collectText(root)),
      etaA: childText(cards[0], 'orch-card__eta'),
      etaB: childText(cards[1], 'orch-card__eta'),
      titleA: findAll(cards[0], node => withClass(node, 'orch-card__eta'))[0].props.title,
      done: childText(cards[3], 'orch-card__status'),
      emitted: emitted.at(-1),
    }
    app.unmount()
    return out
  }

  // 词条尚未合入（当前语言包原样）：走组件内兜底，中英各自完整，且不产生 key 缺失告警
  const rawZh = await run('zh', null)
  assert.equal(rawZh.etaA, '预计 ~3-5m')
  assert.equal(rawZh.etaB, '已超出预估 · 仍在执行')
  assert.equal(rawZh.done, '✓ 上轮耗时 1m 15s')
  assert.equal(rawZh.emitted.text, '预计还需 ~3m')
  const rawEn = await run('en', null)
  assert.equal(rawEn.etaA, 'Est. ~3-5m')
  assert.equal(rawEn.done, '✓ Last run 1m 15s')
  for (const out of [rawZh, rawEn]) assert.doesNotMatch(out.whole, /agent\.orchPanel/)

  // 词条合入后：以语言包为准（含命名插值），无需再改组件
  const mergedZh = await run('zh', messages)
  assert.equal(mergedZh.etaA, '预计 ~3-5m', '语言包的「预计 ~{range}m」正确编译')
  assert.equal(mergedZh.etaB, '超出预估啦')
  assert.equal(mergedZh.done, '✓ 上轮跑了 1m 15s')
  assert.equal(mergedZh.emitted.text, '还需 ~3m')
  assert.equal(mergedZh.titleA, '已按同模型实测校准')
  const mergedEn = await run('en', messages)
  assert.equal(mergedEn.etaA, 'Est. ~3-5 minutes')
  assert.equal(mergedEn.etaB, 'Past the estimate')
  assert.equal(mergedEn.emitted.text, '~3m left')

  assert.equal(warnings.filter(message => /not found|key/i.test(message)).length, 0, `不应出现 key 缺失类告警：${warnings.join(' | ')}`)
})

test('OrchestratorPanel 空态与样式契约：双列网格、四家品牌色、零 @keyframes、零 provider 字面量分支', async (context) => {
  useFakeClock(context)
  const { root } = await mountPanel(context, { rows: [], lang: 'zh' })
  assert.match(collectText(root), /暂无编排活动/)
  const panel = await mountPanel(context, { rows: makeRows(), lang: 'en' })
  assert.doesNotMatch(collectText(panel.root), /暂无编排活动/)

  const source = read(ORCH_PANEL)
  assert.equal((source.match(/@keyframes/g) || []).length, 0, 'OrchestratorPanel 的 @keyframes 数量必须为 0')
  assert.doesNotMatch(source, /animation\s*:[^;}]*infinite|orch-pulse/)
  assert.match(source, /\.orch-panel\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(320px,\s*1fr\)\)/)
  assert.match(source, /\.orch-card__provider\.is-claude\s*\{[^}]*#e8a23d/i)
  assert.match(source, /\.orch-card__provider\.is-codex\s*\{[^}]*#2f9e8f/i)
  assert.match(source, /\.orch-card__provider\.is-antigravity\s*\{[^}]*#5B7CFA/i)
  assert.match(source, /\.orch-card__provider\.is-codebuddy\s*\{[^}]*#2E90FA/i)
  assert.match(source, /\.orch-card__progress-track\s*\{[^}]*height:\s*3px/)
  // 徽章色只走 CSS 类：模板 / 脚本里不得出现按 provider id 写死的分支
  assert.doesNotMatch(source, /row\.provider\s*===?\s*['"]/)
  assert.match(source, /inject\('topDockSetTabMeta', null\)/)
  assert.match(source, /'eta-summary'/)
})

// ═══════════════════════ 5. TopDock 指挥舱顶栏 ═══════════════════════

const tabTexts = root => findAll(root, node => withClass(node, 'top-dock__tab')).map(node => compact(segments(node)).trim())

test('TopDock：subLabel 胶囊经 props 与 provide 联动；仅函数型副标签占用 1s 心跳，卸载清表', async (context) => {
  const clock = useFakeClock(context)
  const timers = useFakeTimers(context)
  const checked = checkTemplate(TOP_DOCK, 'topdock-eta-tpl')
  checkStyle(checked.descriptor, checked.descriptor.filename, 'topdock-eta-style')
  const { component: TopDock, source } = loadSfc(TOP_DOCK, 'topdock-eta')
  const activeKey = ref('sessions')
  let setTabMeta = null
  const Child = { setup() { setTabMeta = inject('topDockSetTabMeta', null); return () => h('child-panel') } }
  const { app, root } = mount(() => h(TopDock, {
    tabs: [{ key: 'sessions', label: '会话控制台', badge: '2', accent: true }, { key: 'background', label: '后台任务', subLabel: '预计还需 ~9m' }],
    activeKey: activeKey.value,
    collapsed: false,
  }, { default: () => h(Child) }))
  app.mount(root)
  context.after(() => app.unmount())
  await nextTick()

  // props.subLabel 原生渲染；尚无内部 meta → 零定时器
  assert.equal(typeof setTabMeta, 'function')
  assert.deepEqual(tabTexts(root), ['会话控制台 2', '后台任务 预计还需 ~9m'])
  assert.equal(timers.intervals.size, 0, '无函数型副标签时零定时器')

  // 语义键 'orch' 落到当前激活的宿主 tab，并回传真实 key
  assert.equal(setTabMeta('orch', { subLabel: '预计还需 ~3m' }), 'sessions')
  await nextTick()
  assert.deepEqual(tabTexts(root), ['会话控制台 2 预计还需 ~3m', '后台任务 预计还需 ~9m'])
  assert.equal(timers.intervals.size, 0, '字符串型副标签不需要心跳')

  // 函数型：由 TopDock 的 1s 心跳按秒续算
  const deadline = clock.now + 200_000
  setTabMeta('sessions', { subLabel: now => `预计还需 ~${Math.max(1, Math.ceil((deadline - now) / 60_000))}m` })
  await nextTick()
  assert.equal(tabTexts(root)[0], '会话控制台 2 预计还需 ~4m')
  assert.equal(timers.intervals.size, 1, '仅函数型副标签触发 1s 心跳')
  const tick = [...timers.intervals.values()][0]
  assert.equal(tick.ms, 1000)
  clock.now = deadline - 30_000
  tick.fn()
  await nextTick()
  assert.equal(tabTexts(root)[0], '会话控制台 2 预计还需 ~1m')

  // 切 tab 后按回传的 key 精确更新，不串到新激活的 tab
  activeKey.value = 'background'
  await nextTick()
  setTabMeta('sessions', null)
  await nextTick()
  assert.deepEqual(tabTexts(root), ['会话控制台 2', '后台任务 预计还需 ~9m'])
  assert.equal(timers.intervals.size, 0, '函数型副标签清除 → 心跳停止')
  // 未知键：有激活 tab 时落到激活 tab；没有可落的 tab 时返回空串（不写入）
  assert.equal(setTabMeta('ghost', { subLabel: 'x' }), 'background')
  setTabMeta('background', null)
  activeKey.value = 'nope'
  await nextTick()
  assert.equal(setTabMeta('ghost', { subLabel: 'x' }), '')
  assert.equal(timers.intervals.size, 0)

  assert.match(source, /provide\('topDockSetTabMeta', setTabMeta\)/)
  assert.equal((source.match(/@keyframes/g) || []).length, 0)
  assert.doesNotMatch(source, /animation\s*:[^;}]*infinite/)
})

test('TopDock 单 tab 退化形态同样渲染 subLabel 胶囊', async (context) => {
  useFakeClock(context)
  const { component: TopDock } = loadSfc(TOP_DOCK, 'topdock-eta-single')
  const { app, root } = mount(() => h(TopDock, { tabs: [{ key: 'sessions', label: '会话控制台', subLabel: '预计还需 ~7m' }], collapsed: false }))
  app.mount(root)
  context.after(() => app.unmount())
  await nextTick()
  assert.deepEqual(tabTexts(root), ['会话控制台 预计还需 ~7m'])
})

test('Mission Control 联动：面板把整体剩余预期同步到顶栏胶囊；折叠卸载后有界保留并自动隐去', async (context) => {
  const clock = useFakeClock(context)
  const timers = useFakeTimers(context)
  let rows = []
  stubWindow(context, { orchestratorPanelSnapshot: async () => rows })
  const { component: Panel } = loadSfc(ORCH_PANEL, 'orch-panel-link', panelModules)
  const { component: TopDock } = loadSfc(TOP_DOCK, 'topdock-link')
  const collapsed = ref(false)
  const emitted = []
  const { app, root } = mount(() => h(TopDock, {
    tabs: [{ key: 'sessions', label: '会话控制台', badge: '1', accent: true }],
    activeKey: 'sessions',
    collapsed: collapsed.value,
    'onUpdate:collapsed': value => { collapsed.value = value },
  }, {
    default: () => h(Panel, {
      cwd: 'D:/proj', activeChatKey: '', chats: [], panelActive: true, expanded: !collapsed.value,
      onCount() {}, onRunningCount() {}, onJump() {}, onEtaSummary: payload => emitted.push(payload),
    }),
  }))
  app.mount(root)
  context.after(() => app.unmount())
  await flush()
  assert.deepEqual(tabTexts(root), ['会话控制台 1'], '无运行中会话 → 无胶囊（只剩运行计数徽标）')
  assert.equal(emitted.length, 0, '无可估时会话不发无意义的 null')

  // 两个并行子会话：A 上限 5min 已跑 1min；B 上限 8min 已跑 10s → 整体取最大 ~8m
  rows = [
    { provider: 'claude', chatKey: 'session-a', title: 'A', running: true, cwd: 'D:/proj', runStartedAt: clock.now - 60_000, eta: { estimatedSeconds: 240, minMinutes: 3, maxMinutes: 5, calibratedCount: 0 }, lastDurationMs: 0 },
    { provider: 'codex', chatKey: 'codex-session-b', title: 'B', running: true, cwd: 'D:/proj', runStartedAt: clock.now - 10_000, eta: { estimatedSeconds: 384, minMinutes: 5, maxMinutes: 8, calibratedCount: 0 }, lastDurationMs: 0 },
  ]
  timers.tickAll() // 驱动面板 3s 轮询拉到新快照
  await flush()
  assert.deepEqual(tabTexts(root), ['会话控制台 1 预计还需 ~8m'])
  assert.deepEqual(emitted.at(-1), { text: '预计还需 ~8m', remainingMinutes: 8, overtime: false, estimatedCount: 2 })
  assert.equal(timers.intervals.size, 3, '面板 3s 轮询 + 1s tick + 顶栏 1s 心跳')

  // 顶栏胶囊按秒续算剩余时间（A 已超出、B 未超出 → 整体仍可估）
  clock.now += 5 * 60_000
  timers.tickAll()
  await flush()
  assert.equal(tabTexts(root)[0], '会话控制台 1 预计还需 ~3m')

  // 折叠：面板卸载，胶囊由 TopDock 持有并继续续算；面板定时器随卸载清表
  collapsed.value = true
  await flush()
  assert.equal(findAll(root, node => withClass(node, 'orch-panel')).length, 0, '折叠后面板已卸载')
  assert.equal(timers.intervals.size, 1, '仅剩顶栏 1s 心跳')
  assert.equal(tabTexts(root)[0], '会话控制台 1 预计还需 ~3m', '折叠态胶囊仍在')

  // 超出预估计后无数据源：胶囊自动隐去，不挂过期结论
  clock.now += 5 * 60_000
  timers.tickAll()
  await nextTick()
  assert.equal(tabTexts(root)[0], '会话控制台 1')
})
