/**
 * 状态栏与页脚 golden 的回放台（阶段 3，K.3.1、K.3.2；docs/codehub/migration-plan.md 附录 K.2.4）。
 *
 * 把一串真实的主进程载荷（tests/baseline/metrics/payloads/<provider>.jsonl）按到达顺序喂给三个面板真实的
 * `onMetricsUpdate`、回合起始的重置和查询结果的合并，每一步记下 `buildStatusBarMetricsView` 的输出；
 * 带上 `footer` 选项时每一步再记下页脚（`_turnTokens`），页脚的挂载同样是面板里的原文。
 *
 * 面板函数不是另写一份：从 .vue / .js 源码里按原文切出来，注入协作者后执行。三个面板的协作者（合并、等效判定、
 * 运行态）用的是真实的模块。面板源码默认取工作区；`rev` 给了提交号时用 `git show` 取那一份——golden 由改动前的
 * 接线生成、接线改完再比对，靠的就是这一点。
 *
 * 只读：不碰 Vue 实例，不落盘。
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

import {
  buildAgentTurnMetrics,
  buildStatusBarMetricsView,
  useAgentMetricsController,
} from '../../../packages/agent/src/components/agentCommon/composables/useAgentMetricsController.js'
import { mergeAgentMetrics, areAgentMetricsEquivalent } from '../../../packages/agent/src/components/agentCommon/utils/agentMetricsMerge.mjs'
import { COMMON_METRICS_KEYS } from '../../../packages/agent/src/components/agentCommon/utils/metricsSnapshot.mjs'
import { sanitizePersistedMetrics } from '../../../packages/agent/src/components/agentCommon/utils/persistedMetrics.mjs'
import { attachTurnTokensToLastRenderableMessage, hasMeaningfulTurnTokens } from '../../../packages/agent/src/components/agentCommon/utils/turnTokensAttachment.mjs'
import { areClaudeMetricsEquivalent } from '../../../packages/agent/src/components/claudeCode/utils/claudeMetricsMerge.mjs'
import { claudeMetricsAdapter } from '../../../packages/agent/src/components/claudeCode/utils/claudeMetricsAdapter.mjs'
import { applyClaudeMetrics, markClaudeDone, markClaudeStreamActivity, markClaudeTurnStarting } from '../../../packages/agent/src/components/claudeCode/utils/claudeRuntimeState.mjs'
import { areCodexMetricsEquivalent, mergeCodexMetrics } from '../../../packages/agent/src/components/codeX/utils/codexMetricsMerge.mjs'
import { codexMetricsAdapter } from '../../../packages/agent/src/components/codeX/utils/codexMetricsAdapter.mjs'
import { applyCodexMetrics, markCodexDone, markCodexTurnAccepted, markCodexTurnStarting } from '../../../packages/agent/src/components/codeX/utils/sessionLifecycle.mjs'
import { codeBuddyPanelProfile } from '../../../packages/agent/src/components/codeBuddy/panelProfile.mjs'
import { codexPanelProfile } from '../../../packages/agent/src/components/codeX/panelProfile.mjs'
import { codebuddyMetricsAdapter } from '../../../packages/agent/src/components/codeBuddy/utils/codebuddyMetricsAdapter.mjs'
import { markCodebuddyDone } from '../../../packages/agent/src/components/codeBuddy/utils/codebuddyRuntimeState.mjs'
import { antigravityPanelProfile } from '../../../packages/agent/src/components/antigravity/panelProfile.mjs'
import { antigravityMetricsAdapter } from '../../../packages/agent/src/components/antigravity/utils/antigravityMetricsAdapter.mjs'
import { markAntigravityDone } from '../../../packages/agent/src/components/antigravity/utils/runtimeState.mjs'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
export const BASELINE = path.join(ROOT, 'tests', 'baseline', 'metrics')
const COMPONENTS = 'packages/agent/src/components'

/** Claude 的 4 个额度字段：状态栏对象的默认形状里有 usageApiSessionPct，四家的 golden 一并比较它们。 */
export const USAGE_API_KEYS = Object.freeze(['usageApiSessionPct', 'usageApiWeeklyPct', 'usageApiSessionReset', 'usageApiWeeklyReset'])

export const PROVIDERS = Object.freeze({
  claude: {
    id: 'claude',
    panel: `${COMPONENTS}/claudeCode/index.vue`,
    // 流组合层：sdk-result 定稿的快照（主进程写进 msg._turnTokens）在这里挂上页脚。
    stream: `${COMPONENTS}/claudeCode/composables/useClaudeAgentStream.js`,
    adapter: claudeMetricsAdapter,
  },
  codex: {
    id: 'codex',
    panel: `${COMPONENTS}/agentCommon/components/CliAgentPanelShell.vue`,
    // 流组合层：主进程扫描历史时挂的每回合用量（msg._perTurnTokens）在这里挂上页脚。
    stream: `${COMPONENTS}/codeX/composables/useCodexAgentStream.js`,
    adapter: codexMetricsAdapter,
    profile: codexPanelProfile,
  },
  workbuddy: {
    id: 'workbuddy',
    panel: `${COMPONENTS}/agentCommon/components/CliAgentPanelShell.vue`,
    adapter: codebuddyMetricsAdapter,
    profile: codeBuddyPanelProfile,
  },
  antigravity: {
    id: 'antigravity',
    panel: `${COMPONENTS}/agentCommon/components/CliAgentPanelShell.vue`,
    adapter: antigravityMetricsAdapter,
    profile: antigravityPanelProfile,
  },
})

export const PAYLOAD_FILES = Object.freeze({
  claude: 'tests/baseline/metrics/payloads/claude.jsonl',
  codex: 'tests/baseline/metrics/payloads/codex.jsonl',
  workbuddy: 'tests/baseline/metrics/payloads/workbuddy.jsonl',
  antigravity: 'tests/baseline/metrics/payloads/antigravity.jsonl',
})

/** golden 比较的字段：这一家进快照的字段，加 Claude 的 4 个额度字段（状态栏对象对 usageApiSessionPct 有默认值）。 */
export function comparedKeys(provider) {
  return [...new Set([...PROVIDERS[provider].adapter.keys, ...USAGE_API_KEYS])]
}

export function readPayloads(provider) {
  const file = path.join(ROOT, PAYLOAD_FILES[provider])
  assert.ok(fs.existsSync(file), `缺少 ${PAYLOAD_FILES[provider]}`)
  return fs.readFileSync(file, 'utf8').split('\n').map(line => line.trim()).filter(Boolean).map(line => JSON.parse(line))
}

// ── 源码切片 ────────────────────────────────────────────────────────────────

export function readPanelSource(relative, rev = '') {
  if (!rev) return fs.readFileSync(path.join(ROOT, relative), 'utf8').replace(/\r\n/g, '\n')
  return execFileSync('git', ['show', `${rev}:${relative}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).replace(/\r\n/g, '\n')
}

function skipString(text, start) {
  const quote = text[start]
  for (let index = start + 1; index < text.length; index += 1) {
    if (text[index] === '\\') { index += 1; continue }
    if (text[index] === quote) return index
  }
  throw new Error('源码切片：字符串没有闭合')
}

/** openIndex 指向一个开放的括号：跳过字符串与注释，返回配对的闭合括号的下标。 */
function matchBlock(text, openIndex) {
  const stack = []
  for (let index = openIndex; index < text.length; index += 1) {
    const char = text[index]
    const next = text[index + 1]
    if (char === '/' && next === '/') {
      index = text.indexOf('\n', index)
      if (index < 0) break
      continue
    }
    if (char === '/' && next === '*') {
      index = text.indexOf('*/', index + 2) + 1
      continue
    }
    if (char === "'" || char === '"' || char === '`') { index = skipString(text, index); continue }
    if (char === '{' || char === '(' || char === '[') stack.push(char)
    else if (char === '}' || char === ')' || char === ']') {
      const open = stack.pop()
      assert.ok(open && `${open}${char}`.match(/^\{\}$|^\(\)$|^\[\]$/), `源码切片：括号不配对（${open} 对 ${char}）`)
      if (!stack.length) return index
    }
  }
  throw new Error('源码切片：括号没有闭合')
}

/** 切出一个函数定义：从 anchor 起到函数体的闭合花括号。anchor 要把参数表整个带住（如 `function onMetricsUpdate(data)`）。 */
function sliceFunction(source, anchor) {
  const start = source.indexOf(anchor)
  assert.ok(start >= 0, `源码切片：找不到锚点 ${JSON.stringify(anchor)}`)
  const open = source.indexOf('{', start + anchor.length)
  return source.slice(start, matchBlock(source, open) + 1)
}

/**
 * 同上，但 anchor 只到左括号为止（`function 名(`）：参数表里带解构默认值（`{ replace = false } = {}`）时，
 * 第一个花括号不是函数体，要先跳过整个参数表。
 */
function sliceFunctionDef(source, anchor) {
  const start = source.indexOf(anchor)
  assert.ok(start >= 0, `源码切片：找不到锚点 ${JSON.stringify(anchor)}`)
  const paramsClose = matchBlock(source, start + anchor.length - 1)
  const open = source.indexOf('{', paramsClose)
  return source.slice(start, matchBlock(source, open) + 1)
}

/** 切出一次调用：anchor 以左括号结尾，到配对的右括号为止。 */
function sliceCall(source, anchor) {
  const start = source.indexOf(anchor)
  assert.ok(start >= 0, `源码切片：找不到锚点 ${JSON.stringify(anchor)}`)
  return source.slice(start, matchBlock(source, start + anchor.length - 1) + 1)
}

/**
 * 把一段原文变成可执行的函数。deps 提供这段原文里的自由变量，params 是它操作的对象（如 tab、result）。
 * result 省略时原文自身就是要执行的语句；给了 result 时原文只是定义，执行后把它返回。
 */
function compile(names, body, { params = [], result } = {}) {
  const factory = new Function(...names, ...params, result === undefined ? body : `${body}\nreturn ${result}`)
  return deps => (...args) => factory(...names.map(name => deps[name]), ...args)
}

/** 同上，但原文是一个函数定义（参数表里可以有解构默认值）：返回（deps）=> 可调用的函数本身。 */
function compileDefinition(names, body, fnName) {
  const factory = new Function(...names, `${body}\nreturn ${fnName}`)
  return deps => (...args) => factory(...names.map(name => deps[name]))(...args)
}

/** 从面板源码里切出 `function onMetricsUpdate(data) { … }` 原文，返回（deps）=> 真实函数。 */
function sliceOnMetricsUpdate(source) {
  const text = sliceFunction(source, 'function onMetricsUpdate(data)')
  return compile([
    // Claude
    '_refreshingMetrics', 'activeTab', 'findClaudeTabBySessionId', 'applyClaudeMetrics', 'activeChatId',
    'syncActiveMetricsFromTab', 'getClaudeTabModel', 'syncMetricsTimerForClaudeTab', 'claudeMetricsAdapter',
    // Codex
    'projects', 'debugLog', 'applyCodexMetrics', 'syncMetricsTimerForActiveTabRecord', 'codexMetricsAdapter',
    // 共用壳
    'applyMetricsToTab', 'profile', 'runtime', 'syncFooterTurnTokens', 'metricsAdapter',
  ], text, { result: 'onMetricsUpdate' })
}

/** 切出 `useAgentMetricsController({ … })` 的实参原文，按面板自己的配置生成控制器。 */
function sliceController(source, deps) {
  const anchor = 'useAgentMetricsController('
  const start = source.indexOf(anchor)
  assert.ok(start >= 0, '源码切片：找不到 useAgentMetricsController(')
  const args = source.slice(start + anchor.length, matchBlock(source, start + anchor.length) + 1)
  const options = compile(Object.keys(deps), '', { result: `(${args})` })(deps)()
  return useAgentMetricsController(options)
}

// ── 四家的回放台 ────────────────────────────────────────────────────────────

const noop = () => {}
const getClaudeTabModel = tab => String(tab?.model || '').trim()
const buildNewTurnMetrics = target => buildAgentTurnMetrics(target?.metrics || {})

function pick(object, keys) {
  const out = {}
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(object, key)) out[key] = object[key]
  }
  return out
}

// ── 页脚（_turnTokens）的回放支撑 ───────────────────────────────────────────

let messageSeq = 0
const nextMsgId = () => `msg-${++messageSeq}`

/** 页脚：最后一条用户消息之后、最后一条可渲染的助手消息上的 `_turnTokens`（挂载函数找不到助手消息时会新建一条）。没有就是 null。 */
function footerOf(tab) {
  const messages = tab.messages
  let lastUser = -1
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'user') { lastUser = index; break }
  }
  for (let index = messages.length - 1; index > lastUser; index -= 1) {
    const message = messages[index]
    if (message.role !== 'assistant') continue
    return message._turnTokens ? { ...message._turnTokens } : null
  }
  return null
}

/**
 * 给面板加上消息列表：每个回合开始时入列一条用户消息和一条（空的）助手消息——真实应用里助手消息在本轮第一条
 * 文本到达时创建，先于任何用量载荷；所以“载荷到达时会话不在运行”的情形下总是有一条助手消息可挂。
 */
function withMessages(panel) {
  panel.tab.messages = []
  panel.footer = () => footerOf(panel.tab)
  const turnStart = panel.turnStart
  panel.turnStart = () => {
    panel.tab.messages.push({ id: nextMsgId(), role: 'user', text: '' }, { id: nextMsgId(), role: 'assistant', text: '' })
    return turnStart()
  }
  return panel
}

function createClaudePanel(rev) {
  const source = readPanelSource(PROVIDERS.claude.panel, rev)
  const tab = { id: 'chat-1', sessionId: '', model: '', thinking: false, metrics: undefined }
  const controller = sliceController(source, { areClaudeMetricsEquivalent, markClaudeStreamActivity })
  const onMetricsUpdate = sliceOnMetricsUpdate(source)({
    _refreshingMetrics: false,
    activeTab: { value: tab },
    findClaudeTabBySessionId: sessionId => (sessionId && sessionId === tab.sessionId ? tab : null),
    applyMetricsToTab: controller.applyMetricsToTab,
    applyClaudeMetrics,
    activeChatId: { value: tab.id },
    syncActiveMetricsFromTab: noop,
    getClaudeTabModel,
    syncMetricsTimerForClaudeTab: noop,
    claudeMetricsAdapter,
  })()

  // 回合起始（sendMessage）：tab.metrics 换成清零后的新对象，随后 markClaudeTurnStarting。
  const resetAnchor = source.indexOf('...buildNewClaudeTurnMetrics(tab),')
  assert.ok(resetAnchor >= 0, '源码切片：找不到 ...buildNewClaudeTurnMetrics(tab),')
  const resetStart = source.lastIndexOf('tab.metrics = {', resetAnchor)
  const turnStartReset = compile(
    ['buildNewClaudeTurnMetrics', 'getClaudeTabModel'],
    source.slice(resetStart, matchBlock(source, source.indexOf('{', resetStart)) + 1),
    { params: ['tab'] },
  )

  // 查询结果的合并有两处（互动路径用 tab，await 路径用 chat）：原文各切一份。
  const queryMerge = variable => {
    const head = `if (!result.model) result.model = getClaudeTabModel(${variable})`
    const start = source.indexOf(head)
    assert.ok(start >= 0, `源码切片：找不到 ${head}`)
    const tailIndex = source.indexOf(`${variable}.metrics = `, start)
    assert.ok(tailIndex >= 0, `源码切片：找不到 ${variable}.metrics = `)
    const end = matchBlock(source, source.indexOf('{', tailIndex))
    return compile(['getClaudeTabModel', 'claudeMetricsAdapter'], source.slice(start, end + 1), { params: ['result', variable] })
  }
  const queryMergeTab = queryMerge('tab')
  const queryMergeChat = queryMerge('chat')
  const queryDeps = { getClaudeTabModel, claudeMetricsAdapter }

  // 流的 result 分支里那一次挂载（useClaudeAgentStream.js）：主进程已把 sdk-result 定稿的快照写进 msg._turnTokens；
  // 终值来源（adapter 的 'given'）与六字段的取法在流源码里，这里按同样的两步调用它。
  // 第三个参数 msg 给改动前的原文用（那版是 `{ ...msg._turnTokens }`）；接线后的原文取 turnTokens 参数。
  const attachResult = compile(
    ['attachTurnTokensToLastRenderableMessage', 'nextMsgId', 'onNewMessage'],
    sliceCall(readPanelSource(PROVIDERS.claude.stream, rev), 'attachTurnTokensToLastRenderableMessage('),
    { params: ['msgs', 'turnTokens', 'msg'] },
  )
  const attachResultDeps = { attachTurnTokensToLastRenderableMessage, nextMsgId, onNewMessage: noop }

  const view = () => buildStatusBarMetricsView(tab, { model: getClaudeTabModel(tab), compacting: Boolean(tab._compacting) })
  return {
    tab,
    bind(sessionId) { if (!tab.sessionId) tab.sessionId = sessionId },
    restore(metrics, model) { tab.metrics = metrics ? { ...metrics } : undefined; tab.model = model || ''; tab.thinking = false },
    turnStart() {
      turnStartReset({ buildNewClaudeTurnMetrics: buildNewTurnMetrics, getClaudeTabModel })(tab)
      markClaudeTurnStarting(tab, 0)
      return view()
    },
    push: data => onMetricsUpdate(data),
    done() { markClaudeDone(tab, {}) },
    // 回合结束后的重试用 await 路径（chat），重开后的切会话用互动路径（tab）。
    query(result, { path = 'await' }) {
      const merge = path === 'interaction' ? queryMergeTab : queryMergeChat
      merge(queryDeps)(result, tab)
    },
    // 流的 result 消息：主进程写进 msg._turnTokens 的定稿快照经 Claude 的 adapter 取六字段，再走流的原文挂上。
    resultMessage(turnTokens) {
      attachResult(attachResultDeps)(tab.messages, claudeMetricsAdapter.pickTurnTokens(turnTokens), { _turnTokens: turnTokens })
    },
    view,
  }
}

function createCodexPanel(rev) {
  const source = readPanelSource(PROVIDERS.codex.panel, rev)
  const tab = { id: 'chat-1', sessionId: '', model: '', thinking: false, metrics: undefined }
  const controller = sliceController(source, { mergeCodexMetrics, areCodexMetricsEquivalent, codexMetricsAdapter })
  const onMetricsUpdate = sliceOnMetricsUpdate(source)({
    projects: { value: [{ chats: [tab] }] },
    debugLog: noop,
    applyMetricsToTab: controller.applyMetricsToTab,
    activeChatId: { value: tab.id },
    applyCodexMetrics,
    syncMetricsTimerForActiveTabRecord: noop,
    syncActiveMetricsFromTab: noop,
    codexMetricsAdapter,
  })()
  const turnAccepted = compile(
    ['markCodexTurnAccepted', 'buildNewTurnMetrics', 'codexDefaultModel'],
    sliceCall(source, 'markCodexTurnAccepted('),
    { params: ['tab'] },
  )
  const turnAcceptedDeps = { markCodexTurnAccepted, buildNewTurnMetrics, codexDefaultModel: { value: '' } }
  // 页脚的两个挂载处都是原文：refreshMetricsForChat 两处调的 syncCodexFooterTurnTokens（codeX/index.vue），
  // 与流组合层的 attachPerTurnTokens（useCodexAgentStream.js，主进程扫描历史时挂的每回合用量）。
  const syncFooter = compileDefinition(
    ['hasMeaningfulTurnTokens', 'attachTurnTokensToLastRenderableMessage', 'nextMsgId', 'codexMetricsAdapter'],
    sliceFunctionDef(source, 'function syncCodexFooterTurnTokens('),
    'syncCodexFooterTurnTokens',
  )
  const syncFooterDeps = { hasMeaningfulTurnTokens, attachTurnTokensToLastRenderableMessage, nextMsgId, codexMetricsAdapter }
  const attachPerTurn = compileDefinition(
    ['attachTurnTokensToLastRenderableMessage', 'codexMetricsAdapter'],
    sliceFunctionDef(readPanelSource(PROVIDERS.codex.stream, rev), 'function attachPerTurnTokens('),
    'attachPerTurnTokens',
  )
  const attachPerTurnDeps = { attachTurnTokensToLastRenderableMessage, codexMetricsAdapter }
  const view = () => buildStatusBarMetricsView(tab, { model: tab.model || tab.metrics?.model || '', compacting: Boolean(tab._compacting) })
  return {
    tab,
    bind(sessionId) { if (!tab.sessionId) tab.sessionId = sessionId },
    restore(metrics, model) { tab.metrics = metrics ? { ...metrics } : undefined; tab.model = model || ''; tab.thinking = false },
    turnStart() {
      markCodexTurnStarting(tab, 0)
      turnAccepted(turnAcceptedDeps)(tab)
      return view()
    },
    push: data => onMetricsUpdate(data),
    done() { markCodexDone(tab, {}) },
    // 查询结果与推送走同一个 onMetricsUpdate（refreshMetricsForChat 的两处都是这样调的）；
    // 在那之前，会话不在运行时先把查询结果挂上页脚（replace: true，两处都是）。
    query(result) {
      if (!tab.thinking) syncFooter(syncFooterDeps)(tab, result, { replace: true })
      onMetricsUpdate({ ...result, sessionId: tab.sessionId, thinking: Boolean(tab.thinking) })
    },
    perTurn: (perTurnTokens, options) => attachPerTurn(attachPerTurnDeps)(tab, perTurnTokens, options),
    view,
  }
}

function createShellPanel(provider, rev) {
  const spec = PROVIDERS[provider]
  const source = readPanelSource(spec.panel, rev)
  const profile = spec.profile
  const tab = { id: 'chat-1', sessionId: '', model: '', thinking: false, metrics: undefined }
  // 改动前的源码用的是公共版的等效判定；接线之后用 profile.metrics.adapter（各家 panelProfile 里声明的那一个）。
  const controller = sliceController(source, { mergeAgentMetrics, areAgentMetricsEquivalent, profile })
  // 页脚的挂载（syncFooterTurnTokens）也是壳里的原文；挂到消息上的那一步用真实的 turnTokensAttachment。
  const syncFooter = compileDefinition(
    ['hasMeaningfulTurnTokens', 'attachTurnTokensToLastRenderableMessage', 'nextMsgId', 'profile'],
    sliceFunctionDef(source, 'function syncFooterTurnTokens('),
    'syncFooterTurnTokens',
  )
  const syncFooterDeps = { hasMeaningfulTurnTokens, attachTurnTokensToLastRenderableMessage, nextMsgId, profile }
  const onMetricsUpdate = sliceOnMetricsUpdate(source)({
    projects: { value: [{ chats: [tab] }] },
    applyMetricsToTab: controller.applyMetricsToTab,
    profile,
    runtime: profile.runtime,
    syncFooterTurnTokens: (target, metrics, options) => syncFooter(syncFooterDeps)(target, metrics, options),
    activeChatId: { value: tab.id },
    syncMetricsTimerForActiveTabRecord: noop,
    syncActiveMetricsFromTab: noop,
  })()
  const turnAccepted = compile(
    ['runtime', 'buildNewTurnMetrics', 'defaultModel'],
    sliceCall(source, 'runtime.markTurnAccepted('),
    { params: ['tab'] },
  )
  const turnAcceptedDeps = { runtime: profile.runtime, buildNewTurnMetrics, defaultModel: { value: '' } }
  const view = () => buildStatusBarMetricsView(tab, { model: tab.model || tab.metrics?.model || '' })
  return {
    tab,
    bind(sessionId) { if (!tab.sessionId) tab.sessionId = sessionId },
    restore(metrics, model) { tab.metrics = metrics ? { ...metrics } : undefined; tab.model = model || ''; tab.thinking = false },
    turnStart() {
      profile.runtime.markTurnStarting(tab, 0)
      turnAccepted(turnAcceptedDeps)(tab)
      return view()
    },
    push: data => onMetricsUpdate(data),
    // 回合结束：各家的流组合层把自己的 done 交给共用壳（useCodebuddyAgentStream / useAntigravityAgentStream）。
    done() {
      if (provider === 'workbuddy') markCodebuddyDone(tab, {})
      else if (provider === 'codex') markCodexDone(tab, {})
      else markAntigravityDone(tab, {})
    },
    // CodeX 的查询结果由 codexPanelRuntime.refreshMetricsForChat 经壳的 onMetricsUpdate 喂入；
    // 共用壳本身没有查询 IPC，其余家重开后状态栏是空的。
    query: provider === 'codex'
      ? (result) => onMetricsUpdate({ ...result, sessionId: tab.sessionId, thinking: Boolean(tab.thinking) })
      : null,
    view,
  }
}

export function createPanel(provider, rev = '') {
  if (provider === 'claude') return createClaudePanel(rev)
  if (provider === 'codex') return createShellPanel('codex', rev)
  return createShellPanel(provider, rev)
}

// ── 回放 ────────────────────────────────────────────────────────────────────

/**
 * 按到达顺序回放一串事件，返回每一步之后的状态栏对象（只留 comparedKeys 的字段）。
 *
 * 事件（tests/baseline/metrics/payloads/*.jsonl 每行一条）：
 *   - `phase` 变化：新的一个阶段。同一会话的连续回合里，每个回合的第一条事件之前做回合起始的重置；
 *     进入 `reopen` 时按落盘再恢复的路径重建会话（当前回合的六个字段与 thinking 不进面板状态）。
 *   - `kind: 'push'`：onMetricsUpdate(载荷)。
 *   - `kind: 'done'`：回合结束。
 *   - `kind: 'query'`：查询结果并进 tab.metrics。
 *
 * 选项：
 *   - `footer`：每一步再记下页脚（`_turnTokens`）。面板带上消息列表；Claude 的 `done` 之前按流里 result 分支的原文
 *     挂一次页脚，样本取这一轮最后一条 `thinking: false` 的推送（sdk-result 的定稿快照，主进程把它写进 msg._turnTokens）。
 *   - `idle`：每一条事件之前把会话置为“不在运行”——回放“载荷到达时会话不在运行”的情形（K.1.4 第三行）。
 */
export function replayStatusBar(provider, events, { rev = '', keys = comparedKeys(provider), footer = false, idle = false } = {}) {
  const panel = footer ? withMessages(createPanel(provider, rev)) : createPanel(provider, rev)
  const steps = []
  let phase = ''
  let model = ''
  let lastFinalPush = null
  for (const event of events) {
    if (event.phase !== phase) {
      const reopening = event.phase === 'reopen' && phase !== ''
      phase = event.phase
      lastFinalPush = null
      if (reopening) {
        // 重开应用：会话按落盘再恢复的路径重建。
        panel.restore(sanitizePersistedMetrics(panel.tab.metrics), model)
        steps.push({ seq: null, event: 'restore', phase, view: pick(panel.view(), keys), ...(footer ? { footer: panel.footer() } : {}) })
      } else {
        const first = event.kind === 'push' ? event.payload : null
        if (first?.sessionId && !panel.tab.sessionId) panel.bind(first.sessionId)
        // 会话的型号不由回放台写：Codex 与共用壳的面板自己按载荷写 tab.model；Claude 的 tab.model 是用户在会话里
        // 选的型号，没选就是空（状态栏的型号来自载荷里的 model）。只在重开时记下渠道的型号——重启后应用把它当作默认型号。
        if (first?.model) model = first.model
        steps.push({ seq: null, event: 'turn-start', phase, view: pick(panel.turnStart(), keys), ...(footer ? { footer: panel.footer() } : {}) })
      }
    }
    if (idle) panel.tab.thinking = false
    if (event.kind === 'push') {
      panel.push(event.payload)
      if (event.payload?.thinking === false) lastFinalPush = event.payload
    } else if (event.kind === 'done') {
      if (footer && provider === 'claude' && lastFinalPush) {
        // 主进程写进流里 result 消息 msg._turnTokens 的定稿快照（claudeAgent.js:3753-3759）：五个字段，不含 costUsd
        // （快照里的 costUsd 只进状态栏的载荷，不进页脚）。
        panel.resultMessage({
          inputTokens: lastFinalPush.inputTokens,
          outputTokens: lastFinalPush.outputTokens,
          cacheReadTokens: lastFinalPush.cacheReadTokens,
          cacheCreationTokens: lastFinalPush.cacheCreationTokens,
          durationMs: lastFinalPush.durationMs,
        })
      }
      panel.done()
    } else if (event.kind === 'query') {
      // 主进程回 null 时面板什么都不做（Claude 的两处合并都在 `if (result)` 里）。
      if (event.payload) panel.query(event.payload, { path: phase === 'reopen' ? 'interaction' : 'await' })
    } else {
      assert.fail(`不认识的事件类型：${event.kind}`)
    }
    steps.push({ seq: event.seq ?? null, event: event.kind, phase, view: pick(panel.view(), keys), ...(footer ? { footer: panel.footer() } : {}) })
  }
  return { steps, tab: panel.tab }
}

/** 载荷（推送与查询结果）里出现过的全部键，按首次出现的顺序。 */
export function payloadKeys(events) {
  const keys = []
  for (const event of events) {
    if ((event.kind !== 'push' && event.kind !== 'query') || !event.payload) continue
    for (const key of Object.keys(event.payload)) {
      if (!keys.includes(key)) keys.push(key)
    }
  }
  return keys
}

export { COMMON_METRICS_KEYS }
