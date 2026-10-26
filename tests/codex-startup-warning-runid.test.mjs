/**
 * CodeX 0.162 升级回归测试
 *
 * 背景：codex ≥0.162 每轮 exec 进程启动时在 turn.started 之前发出
 * item.completed type=error 的配置告警（id 固定 item_0/1/2），且非代理链路
 * 真实工具项 id 每进程从 item_0 重启。应用每轮新开 CLI 进程，裸 id 跨轮碰撞，
 * upsert 会覆盖位于对话上方的旧卡片（"渲染到上面去"）。
 *
 * 修复契约：
 *   1. 主进程在转发 item 事件时附带 _runId；renderer 用它给 upsert 键加前缀，
 *      跨轮同 id 不再互相覆盖。
 *   2. pre-turn error 由主进程直接拦截：只记主进程日志（按会话/文本去重），
 *      不再下发到对话渲染（曾短暂渲染为 ⚠️ system 提示，因每个新会话都重复
 *      出现、对用户构成干扰而改为完全抑制）；renderer 收到 startup_warning
 *      亦一律忽略（纵深防御）。
 *   3. 正常 mid-turn error item 仍渲染为 Error 工具卡（不得误伤）。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { ref } from 'vue'

globalThis.requestIdleCallback = globalThis.requestIdleCallback || ((cb) => setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 0 }), 0))
globalThis.window = globalThis.window || { electronAPI: {} }

import { useCodexAgentStream } from '../packages/agent/src/components/codeX/composables/useCodexAgentStream.js'

function createHarness() {
  let msgId = 0
  const tab = {
    id: 'chat-1',
    sessionId: 'sess-1',
    cwd: 'D:/repo',
    messages: [],
    thinking: false,
    currentAssistantId: null,
  }
  const projects = ref([{ id: 'proj-1', chats: [tab] }])
  const tabs = ref([tab])
  const nextMsgId = () => `msg-${++msgId}`

  const stream = useCodexAgentStream({
    tabs,
    projects,
    getActiveProjectId: () => 'proj-1',
    isPanelActive: ref(true),
    onBackgroundTaskDone: () => {},
    scrollBottom: () => {},
    saveHistory: () => {},
    nextMsgId,
    isWriteTool: () => false,
    isEditTool: () => false,
    isBashTool: (name) => ['shell', 'bash'].includes(String(name || '').toLowerCase()),
    isReadTool: () => false,
    inferToolFailureFromText: () => false,
    createToolMessage: (opts) => ({ id: nextMsgId(), role: 'tool', ...opts }),
    onNewMessage: () => {},
    trimMessages: () => {},
    onCompactBoundary: () => {},
  })

  return { tab, stream }
}

function sendItem(stream, item, { eventType = 'item.completed', runId = '' } = {}) {
  stream.onAgentMessage({ sessionId: 'sess-1', msg: { type: eventType, item, ...(runId ? { _runId: runId } : {}) } })
}

test('跨轮同 id 不再互相覆盖：runId 前缀隔离 upsert 键', () => {
  const { tab, stream } = createHarness()

  // 第 1 轮：直连 provider 下工具项 id 为 item_3
  sendItem(stream, { id: 'item_3', type: 'command_execution', command: 'ls turn1', status: 'completed', aggregated_output: 'out1' }, { runId: 'run-A' })
  // 第 2 轮：新进程 id 重启，又来一个 item_3
  sendItem(stream, { id: 'item_3', type: 'command_execution', command: 'ls turn2', status: 'completed', aggregated_output: 'out2' }, { runId: 'run-B' })

  const cards = tab.messages.filter(m => m.role === 'tool')
  assert.equal(cards.length, 2, '两轮应各有独立卡片')
  assert.equal(cards[0].bashCmd, 'ls turn1', '第 1 轮卡片不被第 2 轮覆盖')
  assert.equal(cards[1].bashCmd, 'ls turn2')
  assert.notEqual(cards[0].toolUseId, cards[1].toolUseId)
})

test('同一轮内 item.started → item.completed 仍复用同一张卡', () => {
  const { tab, stream } = createHarness()

  sendItem(stream, { id: 'item_3', type: 'command_execution', command: 'ls', status: 'in_progress' }, { eventType: 'item.started', runId: 'run-A' })
  sendItem(stream, { id: 'item_3', type: 'command_execution', command: 'ls', status: 'completed', aggregated_output: 'done' }, { eventType: 'item.completed', runId: 'run-A' })

  const cards = tab.messages.filter(m => m.role === 'tool')
  assert.equal(cards.length, 1, '同轮同 id 必须 upsert 为一张卡')
  assert.equal(cards[0].status, 'done')
})

test('无 _runId（旧主进程/历史路径）时行为不变', () => {
  const { tab, stream } = createHarness()

  sendItem(stream, { id: 'fc_1', call_id: 'c1', type: 'function_call', name: 'shell_command', arguments: '{"command":"pwd"}', status: 'completed' })
  const cards = tab.messages.filter(m => m.role === 'tool')
  assert.equal(cards.length, 1)
  assert.equal(cards[0].toolUseId, 'c1', '无前缀，保持原始 id')
})

test('startup_warning 完全不渲染：不生成 system 提示，也不生成 Error 工具卡', () => {
  const { tab, stream } = createHarness()

  stream.onAgentMessage({
    sessionId: 'sess-1',
    msg: { type: 'system', subtype: 'startup_warning', message: { content: [{ type: 'text', text: 'api_format is ignored.' }] } },
  })

  assert.equal(tab.messages.length, 0, '启动告警不得进入对话渲染')
  assert.ok(!tab.messages.some(m => m.role === 'tool'), '不得生成工具卡')
})

test('mid-turn error item 仍渲染为 Error 工具卡（不误伤正常错误渲染）', () => {
  const { tab, stream } = createHarness()

  sendItem(stream, { id: 'item_7', type: 'error', message: 'real execution error' }, { runId: 'run-A' })

  const cards = tab.messages.filter(m => m.role === 'tool')
  assert.equal(cards.length, 1)
  assert.equal(cards[0].toolName, 'error')
  assert.equal(cards[0].status, 'error')
  assert.equal(cards[0].text, 'real execution error')
})
