'use strict'
// beta.43 运行态对账回归测试：
// 用户报告"会话明明在跑，侧栏没亮运行中"。根因：populateProjectChatsFromScan
// 全量替换 chats（新对象 thinking=false），运行中会话的 UI tab 退化为 IDLE 后被
// markClaudeStreamActivity 的 IDLE 守卫卡死——流式内容照常渲染但侧栏圆点、输入
// 锁、停止按钮永不自愈。修复 = restoreClaudeActiveRuns（主进程 agentSessions
// 权威列表重新点亮）+ useClaudeAgentStream 的 IDLE 唤醒（working 消息到达即
// markClaudeTurnStarting）。本文件锁定两条链的行为。

const test = require('node:test')
const assert = require('node:assert/strict')

// .mjs 具名导出：统一走动态 import（node:test 用例 async 化）
const MOD_PATH = '../packages/agent/src/components/claudeCode/utils/claudeRuntimeState.mjs'
let CLAUDE_RUNTIME_STATES = null
async function loadModule() {
  const m = await import(MOD_PATH)
  if (!CLAUDE_RUNTIME_STATES) CLAUDE_RUNTIME_STATES = m.CLAUDE_RUNTIME_STATES
  return m
}

function makeTab(overrides = {}) {
  return {
    id: 'chat-1',
    sessionId: 'claude::cmd-aaa-1111',
    thinking: false,
    messages: [],
    metrics: {},
    ...overrides,
  }
}

test('旧行为回归：IDLE 态收到流活动被守卫忽略（bug 温床，修复后由唤醒分支先标记）', async () => {
  const m = await loadModule()
  const tab = makeTab()
  // 模拟扫描重建后的 IDLE tab 收到 assistant 流消息：仅 markClaudeStreamActivity
  // 不点亮（守卫）——这是 bug 的机制基础，唤醒分支（渲染端调用方）必须先
  // markClaudeTurnStarting。此用例锁定守卫语义不被误改。
  m.markClaudeStreamActivity(tab, { type: 'assistant' })
  assert.equal(tab.thinking, false)
  assert.equal(tab._claudeRuntimeState, undefined)
})

test('唤醒链：markClaudeTurnStarting 后流活动放行并进入 STREAMING', async () => {
  const m = await loadModule()
  const tab = makeTab()
  m.markClaudeTurnStarting(tab)
  assert.equal(tab.thinking, true)
  assert.equal(tab._claudeRuntimeState, CLAUDE_RUNTIME_STATES.STARTING)
  m.markClaudeStreamActivity(tab, { type: 'assistant' })
  assert.equal(tab._claudeRuntimeState, CLAUDE_RUNTIME_STATES.STREAMING)
  assert.equal(tab.thinking, true)
  // run 结束（AGENT_DONE 链）恢复 IDLE，thinking 熄灭 —— 唤醒不会造成永久亮
  m.markClaudeDone(tab, { reason: 'completed' })
  assert.equal(tab.thinking, false)
  assert.equal(tab._claudeRuntimeState, CLAUDE_RUNTIME_STATES.DONE)
})

test('restoreClaudeActiveRuns：扫描重建的 IDLE tab 按权威 run 列表点亮，thinkingStart 回填 run.startedAt', async () => {
  const m = await loadModule()
  const idle = makeTab() // 扫描重建产物：thinking=false、无 runtime state
  const startedAt = Date.now() - 90_000
  const restored = m.restoreClaudeActiveRuns([idle], [
    { chatKey: 'claude::cmd-aaa-1111', runId: 'claude-run-11', startedAt, model: 'GLM-5.3' },
    { chatKey: 'claude::cmd-other-9999', runId: 'claude-run-12', startedAt, model: '' }, // 无匹配 chat
  ])
  assert.equal(restored, 1)
  assert.equal(idle.thinking, true)
  assert.equal(idle.metrics.thinking, true)
  assert.equal(idle._claudeRuntimeState, CLAUDE_RUNTIME_STATES.STARTING)
  assert.equal(idle._thinkingStart, startedAt) // 计时起点回填真实 run 起点
})

test('restoreClaudeActiveRuns：已在跑的 tab 不重置计时；空列表/空 chats no-op', async () => {
  const m = await loadModule()
  const running = makeTab()
  const t0 = Date.now() - 5_000
  m.markClaudeTurnStarting(running, t0)
  const restored = m.restoreClaudeActiveRuns([running], [
    { chatKey: running.sessionId, runId: 'r1', startedAt: Date.now() - 60_000 },
  ])
  assert.equal(restored, 1)
  assert.equal(running._thinkingStart, t0) // 未被 run.startedAt 覆盖

  assert.equal(m.restoreClaudeActiveRuns([], [{ chatKey: 'x' }]), 0)
  assert.equal(m.restoreClaudeActiveRuns([makeTab()], []), 0)
  assert.equal(m.restoreClaudeActiveRuns([makeTab()], null), 0)
  assert.equal(m.restoreClaudeActiveRuns(null, [{ chatKey: 'x' }]), 0)
})

test('restoreClaudeActiveRuns：点亮后流活动/DONE 链正常闭环（不产生永久运行态）', async () => {
  const m = await loadModule()
  const tab = makeTab()
  m.restoreClaudeActiveRuns([tab], [{ chatKey: tab.sessionId, startedAt: Date.now() }])
  m.markClaudeStreamActivity(tab, { type: 'assistant' })
  assert.equal(tab._claudeRuntimeState, CLAUDE_RUNTIME_STATES.STREAMING)
  m.markClaudeDone(tab, { reason: 'completed' })
  assert.equal(tab.thinking, false)
  // run 结束后同一 run 的对账不应复活（权威列表 run 结束即除名 → 渲染端收到的
  // 列表里不再有该 chatKey；restoreClaudeActiveRuns 对 DONE tab 无动作由调用方
  // 时序保证，这里验证重复点亮场景由新一轮 run 驱动）
  const again = m.restoreClaudeActiveRuns([tab], [])
  assert.equal(again, 0)
})
