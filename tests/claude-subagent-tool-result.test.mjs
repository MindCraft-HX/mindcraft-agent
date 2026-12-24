import test from 'node:test'
import assert from 'node:assert/strict'
import { ref } from 'vue'

globalThis.window = globalThis.window || { electronAPI: { flashTaskbar: () => {} } }

import { useClaudeAgentStream } from '../packages/agent/src/components/claudeCode/composables/useClaudeAgentStream.js'
import {
  applyClaudeToolResult,
  getClaudeToolUseResult,
} from '../packages/agent/src/components/claudeCode/utils/claudeToolResult.mjs'
import { claudeEventsToMessages } from '../packages/agent/src/components/claudeCode/utils/claudeHistoryMessages.mjs'
import claudeHistoryReader from '../packages/agent/electron/claude/historyReader.js'
import { normalizeSubagentCard } from '../packages/agent/src/components/agentCommon/components/messages/tools/subagentCard.mjs'

const { annotateClaudeHistoryMessagesWithTurnTokens } = claudeHistoryReader

function createHarness() {
  let msgId = 0
  const tab = {
    id: 'chat-1',
    sessionId: 'sess-1',
    cwd: 'D:/repo',
    messages: [],
    thinking: false,
    currentAssistantId: null,
    taskState: undefined,
  }
  const tabs = ref([tab])
  const projects = ref([{ id: 'proj-1', chats: [tab] }])
  const nextMsgId = () => `msg-${++msgId}`
  const stream = useClaudeAgentStream({
    tabs,
    projects,
    getActiveProjectId: () => 'proj-1',
    isPanelActive: ref(true),
    scrollBottom: () => {},
    saveHistory: () => {},
    nextMsgId,
    isWriteTool: () => false,
    isEditTool: () => false,
    isBashTool: () => false,
    isReadTool: () => false,
    inferToolFailureFromText: () => false,
    createToolMessage: opts => ({ id: nextMsgId(), role: 'tool', toolResultContent: '', ...opts }),
    onCompactBoundary: () => {},
    onNewMessage: () => {},
    trimMessages: () => {},
  })
  return { tab, stream }
}

function assistantToolUse(id, name, input) {
  return {
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
  }
}

test('Claude live stream preserves Agent/Task/SendMessage/TaskOutput results for subagentCard', () => {
  const cases = [
    {
      toolName: 'Agent', toolUseId: 'toolu-agent-1',
      input: { description: '实时调研', prompt: '检查实时流', subagent_type: 'Explore' },
      outerKey: 'toolUseResult',
      structured: {
        agentId: 'agent-live-123456', status: 'completed',
        content: [{ type: 'text', text: '## 实时报告\n\n**Agent 结果完整。**' }],
      },
      expectedResult: '## 实时报告\n\n**Agent 结果完整。**',
      expectedKind: 'spawn',
    },
    {
      toolName: 'Task', toolUseId: 'toolu-task-1',
      input: { description: '实时任务', prompt: '检查 snake_case' },
      outerKey: 'tool_use_result',
      structured: {
        agentId: 'task-live-1', status: 'completed',
        content: [{ type: 'text', text: '## Task 报告\n\nsnake_case 已保留。' }],
      },
      expectedResult: '## Task 报告\n\nsnake_case 已保留。',
      expectedKind: 'spawn',
    },
    {
      toolName: 'SendMessage', toolUseId: 'toolu-message-1',
      input: { to: 'researcher', content: '发送后续指令' },
      content: [{ type: 'text', text: '## 消息回执\n\n已送达 researcher。' }],
      expectedResult: '## 消息回执\n\n已送达 researcher。',
      expectedKind: 'message',
    },
    {
      toolName: 'TaskOutput', toolUseId: 'toolu-output-1', topLevel: true,
      input: { task_id: 'task-1', block: true, timeout: 1000 },
      outerKey: 'tool_use_result',
      structured: { task_id: 'task-1', status: 'completed', output: '## TaskOutput 结果\n\n后台输出完整。' },
      expectedResult: '## TaskOutput 结果\n\n后台输出完整。',
      expectedKind: 'wait',
    },
  ]

  for (const sample of cases) {
    const { tab, stream } = createHarness()
    stream.onAgentMessage({
      sessionId: 'sess-1',
      msg: assistantToolUse(sample.toolUseId, sample.toolName, sample.input),
    })
    const content = sample.content || [{ type: 'text', text: 'fallback text must not replace structured output' }]
    const msg = sample.topLevel
      ? {
          type: 'tool_result', tool_use_id: sample.toolUseId, content,
          ...(sample.outerKey ? { [sample.outerKey]: sample.structured } : {}),
        }
      : {
          type: 'user',
          ...(sample.outerKey ? { [sample.outerKey]: sample.structured } : {}),
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: sample.toolUseId, content }],
          },
        }
    stream.onAgentMessage({ sessionId: 'sess-1', msg })
    stream.dispose()

    assert.equal(tab.messages.length, 1, sample.toolName)
    const tool = tab.messages[0]
    assert.equal(tool.toolUseId, sample.toolUseId)
    assert.equal(tool.status, 'done')
    assert.equal(typeof tool.toolResultContent, 'string')
    assert.ok(tool.toolResultContent.length > 0, `${sample.toolName} result must reach the UI message`)
    const card = normalizeSubagentCard(tool)
    assert.equal(card.kind, sample.expectedKind)
    assert.equal(card.resultMarkdown, sample.expectedResult)
  }
})

test('Claude late task_notification summary supplements empty output but never replaces a full report', () => {
  const { tab, stream } = createHarness()
  stream.onAgentMessage({
    sessionId: 'sess-1',
    msg: assistantToolUse('agent-notify', 'Agent', { description: 'Notify', prompt: 'Research' }),
  })
  const structured = {
    agentId: 'agent-notify-1', status: 'completed',
    content: [{ type: 'text', text: '## Full Report\n\nKeep every detail.' }],
  }
  stream.onAgentMessage({
    sessionId: 'sess-1',
    msg: {
      type: 'user', toolUseResult: structured,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'agent-notify', content: 'fallback' }] },
    },
  })
  const fullSerialized = tab.messages[0].toolResultContent
  stream.onAgentMessage({
    sessionId: 'sess-1',
    msg: {
      type: 'system', subtype: 'task_notification', task_id: 'task-notify',
      tool_use_id: 'agent-notify', status: 'completed', summary: 'Short summary',
    },
  })
  stream.dispose()
  assert.equal(tab.messages[0].toolResultContent, fullSerialized)
  assert.equal(normalizeSubagentCard(tab.messages[0]).resultMarkdown, '## Full Report\n\nKeep every detail.')
})

test('Claude parallel tool results stay associated by tool_use_id and ambiguous outer output is not duplicated', () => {
  const { tab, stream } = createHarness()
  stream.onAgentMessage({
    sessionId: 'sess-1',
    msg: {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'agent-a', name: 'Agent', input: { description: 'A', prompt: 'Task A' } },
          { type: 'tool_use', id: 'agent-b', name: 'Agent', input: { description: 'B', prompt: 'Task B' } },
        ],
      },
    },
  })
  stream.onAgentMessage({
    sessionId: 'sess-1',
    msg: {
      type: 'user',
      toolUseResult: { agentId: 'ambiguous', content: [{ type: 'text', text: 'must not fan out' }] },
      message: {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'agent-a', content: '## Report A' },
          { type: 'tool_result', tool_use_id: 'agent-b', content: '## Report B' },
        ],
      },
    },
  })
  stream.dispose()

  assert.equal(tab.messages.length, 2)
  assert.equal(tab.messages[0].toolResultContent, '## Report A')
  assert.equal(tab.messages[1].toolResultContent, '## Report B')
  assert.equal(normalizeSubagentCard(tab.messages[0]).resultMarkdown, '## Report A')
  assert.equal(normalizeSubagentCard(tab.messages[1]).resultMarkdown, '## Report B')
  assert.equal(normalizeSubagentCard(tab.messages[0]).agentId, '')
  assert.equal(normalizeSubagentCard(tab.messages[1]).agentId, '')
  assert.equal(getClaudeToolUseResult({
    toolUseResult: { agentId: 'ambiguous' },
    message: { content: [{ type: 'tool_result' }, { type: 'tool_result' }] },
  }, {}), undefined)
})

test('Claude history annotation and flat projection preserve outer Agent/Task structured results', () => {
  const samples = [
    {
      toolName: 'Agent', toolUseId: 'history-agent', outerKey: 'toolUseResult',
      input: { description: '历史 Agent', prompt: '恢复报告' },
      structured: {
        agentId: 'agent-history-123', status: 'completed',
        content: [{ type: 'text', text: '## 历史 Agent 报告\n\n恢复完整。' }],
      },
      expected: '## 历史 Agent 报告\n\n恢复完整。',
    },
    {
      toolName: 'Task', toolUseId: 'history-task', outerKey: 'tool_use_result',
      input: { description: '历史 Task', prompt: '恢复 snake_case 报告' },
      structured: {
        agentId: 'task-history-123', status: 'completed',
        content: [{ type: 'text', text: '## 历史 Task 报告\n\nsnake_case 恢复完整。' }],
      },
      expected: '## 历史 Task 报告\n\nsnake_case 恢复完整。',
    },
  ]

  for (const sample of samples) {
    const entries = [
      assistantToolUse(sample.toolUseId, sample.toolName, sample.input),
      {
        type: 'user',
        [sample.outerKey]: sample.structured,
        message: {
          role: 'user',
          content: [{
            type: 'tool_result', tool_use_id: sample.toolUseId,
            content: [{ type: 'text', text: 'history fallback' }],
          }],
        },
      },
    ]
    // This is the exact loss-prone projection used by both root history readers.
    const forwarded = entries.map(entry => entry.message || entry)
    assert.equal(forwarded[1][sample.outerKey], undefined)
    annotateClaudeHistoryMessagesWithTurnTokens(forwarded, entries)
    assert.deepEqual(forwarded[1][sample.outerKey], sample.structured)

    let id = 0
    const messages = claudeEventsToMessages(forwarded, { nextMsgId: () => ++id })
    assert.equal(messages.length, 1)
    assert.equal(messages[0].toolUseId, sample.toolUseId)
    assert.equal(typeof messages[0].toolResultContent, 'string')
    const card = normalizeSubagentCard(messages[0])
    assert.equal(card.resultMarkdown, sample.expected)
    assert.equal(card.agentId, sample.structured.agentId)
  }
})

test('Claude result adapter leaves Read/Bash/Edit/todo/MCP behavior unchanged', () => {
  const messages = [
    { role: 'tool', toolName: 'Read', toolUseId: 'read-1', status: 'running', readContent: '', toolResultContent: '' },
    { role: 'tool', toolName: 'Bash', toolUseId: 'bash-1', status: 'running', bashOutput: '', toolResultContent: '', expanded: false },
    { role: 'tool', toolName: 'Edit', toolUseId: 'edit-1', status: 'running', newContent: 'new text', toolResultContent: '', expanded: false },
    { role: 'tool', toolName: 'TaskCreate', toolUseId: 'todo-1', status: 'running', toolResultContent: '' },
    { role: 'tool', toolName: 'mcp__mindcraft-orchestrator__orchestrate_status', toolUseId: 'mcp-1', status: 'running', toolResultContent: '' },
  ]
  const deps = {
    inferToolFailureFromText: () => false,
    isBashTool: name => name === 'Bash',
    isReadTool: name => name === 'Read',
    isWriteTool: () => false,
    isEditTool: name => name === 'Edit',
  }
  applyClaudeToolResult(messages, 'read-1', [{ type: 'text', text: 'read body' }], false, deps)
  applyClaudeToolResult(messages, 'bash-1', 'bash body', false, deps)
  applyClaudeToolResult(messages, 'edit-1', 'edit done', false, deps)
  applyClaudeToolResult(messages, 'todo-1', { tasks: [{ id: '9', subject: 'todo' }] }, false, deps)
  applyClaudeToolResult(messages, 'mcp-1', '{"sessions":[]}', false, deps)

  assert.equal(messages[0].readContent, 'read body')
  assert.equal(messages[0].toolResultContent, '')
  assert.equal(messages[1].bashOutput, 'bash body')
  assert.equal(messages[1].expanded, true)
  assert.equal(messages[1].toolResultContent, '')
  assert.equal(messages[2].newContent, 'new text')
  assert.equal(messages[2].expanded, true)
  assert.equal(messages[2].toolResultContent, '')
  assert.equal(messages[3].toolResultContent, JSON.stringify({ tasks: [{ id: '9', subject: 'todo' }] }))
  assert.equal(messages[4].toolResultContent, '{"sessions":[]}')
  assert.ok(messages.every(message => message.status === 'done'))
})
