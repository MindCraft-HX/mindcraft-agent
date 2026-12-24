import test from 'node:test'
import assert from 'node:assert/strict'
import { ref } from 'vue'

globalThis.window = globalThis.window || { electronAPI: { flashTaskbar: () => {} } }

import { useClaudeAgentStream } from '../packages/agent/src/components/claudeCode/composables/useClaudeAgentStream.js'
import { resolveToolMeta } from '../packages/agent/src/components/agentCommon/tools/toolMeta.js'
import { loadLocales, loadSfc, renderComponent, translateWith } from './helpers/sfc-ssr.mjs'

function createHarness() {
  let msgId = 0
  let pendingApprovalCount = 0
  const tab = {
    id: 'chat-1',
    sessionId: 'sess-1',
    cwd: 'D:/repo',
    messages: [],
    thinking: false,
    currentAssistantId: null,
  }
  const tabs = ref([tab])
  const nextMsgId = () => `msg-${++msgId}`

  const stream = useClaudeAgentStream({
    tabs,
    projects: ref([{ id: 'proj-1', chats: [tab] }]),
    getActiveProjectId: () => 'proj-1',
    isPanelActive: ref(true),
    scrollBottom: () => {},
    saveHistory: () => {},
    nextMsgId,
    isWriteTool: name => resolveToolMeta(name).group === 'write',
    isEditTool: name => resolveToolMeta(name).group === 'edit',
    isBashTool: name => String(name || '').toLowerCase() === 'bash',
    isReadTool: name => resolveToolMeta(name).group === 'read',
    inferToolFailureFromText: () => false,
    createToolMessage: (opts) => ({ id: nextMsgId(), role: 'tool', ...opts }),
    onCompactBoundary: () => {},
    onNewMessage: () => {},
    trimMessages: () => {},
    onPendingApproval: () => { pendingApprovalCount++ },
  })

  return { tab, stream, getPendingApprovalCount: () => pendingApprovalCount }
}

test('Claude permission pending triggers pending approval notification hook', () => {
  const { tab, stream, getPendingApprovalCount } = createHarness()

  stream.onAgentPermission({
    sessionId: 'sess-1',
    msg: {
      id: 'req-1',
      tool_name: 'Edit',
      description: 'Allow Claude to edit src/app.js?',
      input: { path: 'src/app.js' },
    },
  })

  assert.equal(getPendingApprovalCount(), 1)
  assert.equal(tab.thinking, true)
  assert.equal(tab.messages.length, 1)
  assert.equal(tab.messages[0].status, 'pending')
  assert.equal(tab.messages[0].requestId, 'req-1')
  assert.equal(tab.messages[0].chatKey, 'sess-1')
  assert.equal(tab.messages[0].toolName, 'Edit')
})

test('live assistant tool_use followed by AGENT_PERMISSION updates MCP/Bash card in-place instead of being swallowed by pushMessage', () => {
  for (const [toolName, input, toolUseId] of [
    ['mcp__mindcraft-orchestrator__orchestrate_send', { session: 'worker-1', prompt: 'run checks' }, 'call_00_mcp_1'],
    ['Bash', { command: 'grep -n "PermissionMode" sdk.d.ts' }, 'call_01_bash_1'],
  ]) {
    const { tab, stream, getPendingApprovalCount } = createHarness()
    stream.onAgentMessage({
      sessionId: 'sess-1',
      msg: {
        type: 'assistant',
        message: {
          content: [{ type: 'tool_use', id: toolUseId, name: toolName, input }],
        },
      },
    })
    assert.equal(tab.messages.length, 1)
    assert.equal(tab.messages[0].status, 'running')

    const requestId = `sess-1:${toolUseId}:1797856389651`
    stream.onAgentPermission({
      sessionId: 'sess-1',
      msg: {
        id: requestId,
        tool_name: toolName,
        toolUseId,
        description: `Claude 请求执行 ${toolName}`,
        input,
      },
    })

    assert.equal(tab.messages.length, 1, `${toolName} must keep a single tool card`)
    const card = tab.messages[0]
    assert.equal(card.status, 'pending', `${toolName} card must transition to pending (never silently dropped)`)
    assert.equal(card.requestId, requestId)
    assert.equal(card.chatKey, 'sess-1')
    assert.equal(card.toolUseId, toolUseId)
    assert.equal(card.expanded, true, `${toolName} pending card must auto-expand to expose Allow/Deny actions`)
    assert.equal(getPendingApprovalCount(), 1)

    // Duplicate delivery of the same requestId must not replay the ask chime.
    stream.onAgentPermission({
      sessionId: 'sess-1',
      msg: { id: requestId, tool_name: toolName, toolUseId, input },
    })
    assert.equal(getPendingApprovalCount(), 1)

    // Simulate user clicking Allow in CliAgentPanelShell -> tool continues running -> tool_result finishes it.
    card.status = 'running'
    card.requestId = ''
    stream.onAgentMessage({
      sessionId: 'sess-1',
      msg: {
        type: 'user',
        message: {
          content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'ok output', is_error: false }],
        },
      },
    })
    assert.equal(card.status, 'done')
  }
})

test('AGENT_PERMISSION arriving before assistant tool_use merges into one pending card and renders interactive Allow/Deny buttons', async () => {
  const { tab, stream, getPendingApprovalCount } = createHarness()
  const toolUseId = 'call_02_early_perm'
  const requestId = `sess-1:${toolUseId}:1797856390000`
  const input = { command: 'ls -la' }

  stream.onAgentPermission({
    sessionId: 'sess-1',
    msg: {
      id: requestId,
      tool_name: 'Bash',
      description: 'Claude 请求执行 Bash',
      input,
    },
  })
  assert.equal(tab.messages.length, 1)
  assert.equal(tab.messages[0].toolUseId, toolUseId, 'toolUseId recovered from requestId envelope')
  assert.equal(tab.messages[0].status, 'pending')

  stream.onAgentMessage({
    sessionId: 'sess-1',
    msg: {
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', id: toolUseId, name: 'Bash', input }],
      },
    },
  })
  assert.equal(tab.messages.length, 1, 'replayed assistant tool_use must not append duplicate running card')
  assert.equal(tab.messages[0].status, 'pending', 'replayed assistant tool_use must not overwrite pending status')
  assert.equal(tab.messages[0].requestId, requestId)
  assert.equal(getPendingApprovalCount(), 1)

  const locales = loadLocales()
  const t = translateWith(locales, 'zh')
  const orchestratorCardModule = await import('../packages/agent/src/components/agentCommon/components/messages/tools/orchestratorCard.mjs')
  const subagentCardModule = await import('../packages/agent/src/components/agentCommon/components/messages/tools/subagentCard.mjs')
  const stub = { props: ['msg', 'icon', 'size', 'status', 'visible', 'card', 'part', 'expanded'], render: () => null }
  const { component: ToolMessageCard } = loadSfc(
    'packages/agent/src/components/claudeCode/components/messages/ToolMessageCard.vue',
    'claude-tool-message-card-perm',
    {
      '../../../agentCommon/components/DiffModal.vue': stub,
      '../../../agentCommon/components/ToolIcon.vue': stub,
      '../../../agentCommon/components/ToolStatusBadge.vue': stub,
      '../../../agentCommon/tools/toolMeta.js': { resolveToolMeta },
      '../../../agentCommon/components/messages/tools/orchestratorCard.mjs': orchestratorCardModule,
      '../../../agentCommon/components/messages/tools/subagentCard.mjs': subagentCardModule,
      '../../../agentCommon/components/messages/tools/todoList.mjs': { formatTaskToolInlineSummary: () => '' },
      '../../../agentCommon/utils/taskPanelState.mjs': { isInlineCollapsibleTaskTool: () => false },
      './tools/ToolWrite.vue': stub,
      './tools/ToolBash.vue': stub,
      './tools/ToolRead.vue': stub,
      './tools/ToolThinking.vue': stub,
      './tools/ToolPlan.vue': stub,
      './tools/ToolTodo.vue': stub,
      '../../../agentCommon/components/messages/tools/ToolAskQuestion.vue': stub,
      '../../../agentCommon/components/messages/tools/ToolOrchestrator.vue': stub,
      './tools/ToolPowerShell.vue': stub,
      '../../../agentCommon/components/messages/tools/ToolAgent.vue': stub,
      './tools/ToolGeneric.vue': stub,
    },
  )
  const html = await renderComponent(ToolMessageCard, { msg: tab.messages[0] }, { locales })
  assert.match(html, /class="tool-permission"/)
  assert.match(html, /Claude 请求执行 Bash/)
  assert.ok(html.includes(t('agent.allow')))
  assert.ok(html.includes(t('agent.deny')))

  // Timeout expiration marks the pending card as error and clears requestId.
  stream.onAgentPermission({
    sessionId: 'sess-1',
    msg: { id: requestId, tool_name: 'Bash', toolUseId, expired: true },
  })
  assert.equal(tab.messages[0].status, 'error')
  assert.equal(tab.messages[0].requestId, '')
  assert.match(tab.messages[0].toolError, /超时/)
})
