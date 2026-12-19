'use strict'

/**
 * Claude 查询 Metrics 的冷路径：后台聚合完的那次 AGENT_METRICS 推送按哪个会话键发出
 * （docs/codehub/migration-plan.md 附录 K.5 第 9 条）。
 *
 * 核对的事实（读代码得出，这里用真实的 IPC handler 实测）：
 *   - 渲染端 onMetricsUpdate 按会话键找会话：`c.sessionId === data.sessionId`
 *     （claudeCode/index.vue 的 findClaudeTabBySessionId）。会话键是应用生成的，
 *     扫描出来的会话是 `s.chatKey || nextSessionId()`，都不是 CLI 的会话 UUID。
 *   - 冷路径（聚合缓存未命中）主进程先回 null，后台聚合完再推送；入参只有 cliSessionId。
 *   - 推送若把 sessionId 填成 cliSessionId，渲染端找不到会话，带着正确数值到达却不显示
 *     （E.7 第 1 项“打开历史会话时状态栏指标可能一直不出现”与它对得上）。
 *
 * 通过生产入口 registerAgentIPCs 挂真实 handler，做法与
 * tests/provider-handlers-characterization.test.cjs 相同：桩替换 electron 与 electron-conf，
 * userData 与 HOME 都在临时目录，不发任何请求。
 */

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

// ── 隔离环境：必须先于任何主进程模块加载 ──────────────────────────────
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'mindcraft-metrics-query-route-'))
const USER_DATA = path.join(SANDBOX, 'userData')
fs.mkdirSync(USER_DATA, { recursive: true })
process.env.HOME = SANDBOX
process.env.USERPROFILE = SANDBOX
process.on('exit', () => {
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }) } catch { /* best-effort */ }
})

const handlers = new Map()
const ipcMain = {
  handle(channel, handler) {
    if (handlers.has(channel)) throw new Error(`duplicate handler: ${channel}`)
    handlers.set(channel, handler)
  },
  on() {},
  once() {},
  removeHandler(channel) { handlers.delete(channel) },
}

// 主进程经 safeSend 推给渲染端的全部 AGENT_METRICS 载荷，按到达顺序。
const pushed = []
const sender = {
  send(channel, payload) { if (channel) pushed.push({ channel, payload }) },
  isDestroyed: () => false,
}
const invoke = (channel, ...args) => Promise.resolve().then(() => {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`no handler for ${channel}`)
  return handler({ sender }, ...args)
})

const electronStub = {
  app: {
    getPath: () => USER_DATA,
    getName: () => 'mindcraft-metrics-query-route-test',
    getVersion: () => '0.0.0',
    isReady: () => true,
    on() {},
    whenReady: () => Promise.resolve(),
  },
  ipcMain,
  BrowserWindow: { getAllWindows: () => [] },
  webContents: { getAllWebContents: () => [] },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  shell: {},
  nativeTheme: {},
}
const electronResolved = require.resolve('electron')
require.cache[electronResolved] = {
  id: electronResolved, filename: electronResolved, loaded: true, exports: electronStub, children: [], parent: null, path: electronResolved, isPreloading: false,
}
class MemoryConf {
  constructor() { this.values = new Map() }
  get(key, fallback) { return this.values.has(key) ? this.values.get(key) : fallback }
  set(key, value) { this.values.set(key, value) }
  delete(key) { this.values.delete(key) }
}
const confResolved = require.resolve('electron-conf')
require.cache[confResolved] = {
  id: confResolved, filename: confResolved, loaded: true, exports: { Conf: MemoryConf }, children: [], parent: null, path: confResolved, isPreloading: false,
}

// claudeMetrics 只换掉查询路径用到的三个函数，其余照旧：路径解析指向沙箱里一个不存在的文件，
// 聚合缓存永远是“未命中”，后台聚合由测试给出结果。
const { CLAUDE_CHANNELS } = require('../packages/agent/shared/ipcChannels')
const claudeMetricsPath = require.resolve('../packages/agent/electron/claudeMetrics')
const realClaudeMetrics = require(claudeMetricsPath)
const background = { next: null }
require.cache[claudeMetricsPath] = {
  id: claudeMetricsPath, filename: claudeMetricsPath, loaded: true, children: [], parent: null, path: claudeMetricsPath, isPreloading: false,
  exports: {
    ...realClaudeMetrics,
    resolveJsonlPath: () => path.join(SANDBOX, 'projects', '-sandbox', 'sess.jsonl'),
    getCachedClaudeAggregate: () => null,
    scheduleBackgroundClaudeAggregate: () => background.next,
  },
}
const productionEntry = require('../packages/agent/electron/index')
/** 渲染端的会话身份函数（ES 模块，在 before 钩子里加载后经这两个包装调用）。 */
let claudeSessionIdentity = null
const getClaudeChatKey = chat => claudeSessionIdentity.getClaudeChatKey(chat)
const getClaudeCliSessionId = chat => claudeSessionIdentity.getClaudeCliSessionId(chat)

test.before(async () => {
  productionEntry.registerAgentIPCs(ipcMain, {
    onWorkspaceOpened() {},
    isWorkspaceAuthorized: () => true,
    getParentWindow: () => null,
  })
  claudeSessionIdentity = await import('../packages/agent/src/components/claudeCode/utils/claudeSessionIdentity.mjs')
})

test.after(() => {
  productionEntry.resetAllProviderRuntimes('metrics-claude-query-route')
})

// 一个扫描出来的历史会话在渲染端的形状：会话键是应用生成的，与 CLI 的会话 UUID 不同。
const CLI_SESSION_ID = '3f2a9c1e-7b4d-4e6a-9c10-5d8b2f1a6e77'
const CHAT_KEY = 'session-chat-12-1734610000000'
const rendererChat = { id: 12, sessionId: CHAT_KEY, cliSessionId: CLI_SESSION_ID }
/** 与渲染端 findClaudeTabBySessionId 同一条查找规则。 */
const findClaudeTabBySessionId = (chats, sessionId = '') => chats.find(c => c.sessionId === sessionId) || null

const aggregate = {
  cwd: '', costUsd: 0.0123, inputTokens: 1772, outputTokens: 124, cacheReadTokens: 2724, cacheCreationTokens: 1500,
  contextUsage: 4400, contextWindow: 200000, durationMs: 8200, speedOutputPerSec: 15,
}

test('前提：历史会话的会话键不是 CLI 会话 UUID；渲染端按会话键严格匹配', () => {
  assert.equal(getClaudeChatKey(rendererChat), CHAT_KEY)
  assert.equal(getClaudeCliSessionId(rendererChat), CLI_SESSION_ID)
  assert.notEqual(getClaudeChatKey(rendererChat), getClaudeCliSessionId(rendererChat))
  // 渲染端拿 CLI 会话 UUID 去找会话，找不到。
  assert.equal(findClaudeTabBySessionId([rendererChat], CLI_SESSION_ID), null)
  assert.equal(findClaudeTabBySessionId([rendererChat], CHAT_KEY), rendererChat)
})

test('已注册 chatKey → cliSessionId 的会话：冷路径的推送带会话键，渲染端找得到', async () => {
  await invoke(CLAUDE_CHANNELS.REGISTER_CLI_SESSIONS, { [CHAT_KEY]: CLI_SESSION_ID })
  const result = await invoke(CLAUDE_CHANNELS.AGENT_QUERY_METRICS, { cliSessionId: CLI_SESSION_ID, model: 'claude-sonnet-4-5' })
  assert.equal(result, null, '冷路径先回 null')
  background.next = Promise.resolve(aggregate)
  await invoke(CLAUDE_CHANNELS.AGENT_QUERY_METRICS, { cliSessionId: CLI_SESSION_ID, model: 'claude-sonnet-4-5' })
  await background.next
  await new Promise(resolve => setImmediate(resolve))

  const metricsPushes = pushed.filter(entry => entry.channel === CLAUDE_CHANNELS.AGENT_METRICS).map(entry => entry.payload)
  const latest = metricsPushes[metricsPushes.length - 1]
  assert.ok(latest, '后台聚合完推送了一次')
  assert.equal(latest.sessionId, CHAT_KEY, '推送按应用生成的会话键发出')
  // 用渲染端的规则拿这次推送找会话。
  assert.equal(findClaudeTabBySessionId([rendererChat], latest.sessionId), rendererChat)
  // 数值与聚合结果逐字段相同（热路径返回的也是这些字段）。
  assert.deepEqual(latest, {
    sessionId: CHAT_KEY,
    model: 'claude-sonnet-4-5',
    thinking: false,
    ...Object.fromEntries(Object.entries(aggregate).filter(([key]) => key !== 'cwd')),
    gitBranch: '',
    gitChanges: 0,
  })
})

test('主进程没有这个 CLI 会话的映射时：推送沿用现状（sessionId 是 cliSessionId）', async () => {
  const unknownCliSessionId = '0b1c2d3e-4f50-4162-8374-95a6b7c8d9e0'
  background.next = Promise.resolve(aggregate)
  const result = await invoke(CLAUDE_CHANNELS.AGENT_QUERY_METRICS, { cliSessionId: unknownCliSessionId, model: '' })
  assert.equal(result, null)
  await background.next
  await new Promise(resolve => setImmediate(resolve))
  const metricsPushes = pushed.filter(entry => entry.channel === CLAUDE_CHANNELS.AGENT_METRICS).map(entry => entry.payload)
  assert.equal(metricsPushes[metricsPushes.length - 1].sessionId, unknownCliSessionId)
})

test('热路径（聚合缓存命中）：查询直接返回对象，不推送', async () => {
  const stub = require.cache[claudeMetricsPath].exports
  stub.getCachedClaudeAggregate = () => ({ ...aggregate, result: { ...aggregate } })
  try {
    pushed.length = 0
    const result = await invoke(CLAUDE_CHANNELS.AGENT_QUERY_METRICS, { cliSessionId: CLI_SESSION_ID, model: 'claude-sonnet-4-5' })
    assert.deepEqual(result, {
      model: 'claude-sonnet-4-5',
      costUsd: aggregate.costUsd,
      inputTokens: aggregate.inputTokens,
      outputTokens: aggregate.outputTokens,
      cacheReadTokens: aggregate.cacheReadTokens,
      cacheCreationTokens: aggregate.cacheCreationTokens,
      contextUsage: aggregate.contextUsage,
      contextWindow: aggregate.contextWindow,
      durationMs: aggregate.durationMs,
      speedOutputPerSec: aggregate.speedOutputPerSec,
      gitBranch: '',
      gitChanges: 0,
    })
    assert.equal(pushed.filter(entry => entry.channel === CLAUDE_CHANNELS.AGENT_METRICS).length, 0)
  } finally {
    stub.getCachedClaudeAggregate = () => null
  }
})
