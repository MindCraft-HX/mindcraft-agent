import test from 'node:test'
import assert from 'node:assert/strict'
import {
  renderContent,
  sliceMarkdownAtSafeBoundary,
} from '../packages/agent/src/components/agentCommon/render.js'
import codebuddyHistoryReader from '../packages/agent/electron/codebuddy/historyReader.js'
import { codebuddyEventsToMessages } from '../packages/agent/src/components/codeBuddy/utils/codebuddyHistoryEvents.mjs'
import {
  isSubagentToolMessage,
  normalizeSubagentCard,
  parseSubagentToolIdentity,
  stripMarkdownForSingleLine,
  unwrapSubagentArgs,
  unwrapSubagentResult,
} from '../packages/agent/src/components/agentCommon/components/messages/tools/subagentCard.mjs'

const { transcriptRowToEvent } = codebuddyHistoryReader

const CLAUDE_AGENT_MSG = {
  role: 'tool',
  toolName: 'Agent',
  rawType: 'tool_use',
  status: 'done',
  text: JSON.stringify({
    description: '调研统一渲染',
    prompt: [
      '### **审计目标**',
      '检查 `ToolAgent.vue` 与 [MessageList.vue](file:///D:/workspace/MessageList.vue)',
      '1. 核实四家子代理格式',
      '2. 返回一份 Markdown 报告',
    ].join('\n'),
    subagent_type: 'Explore',
    model: 'claude-sonnet-4-20250514',
    run_in_background: true,
  }),
  toolResultContent: JSON.stringify({
    content: [{
      type: 'text',
      text: '## 调研报告\n\n**已完成**四家格式审计。\n\n| Provider | 状态 |\n| --- | --- |\n| Claude | 通过 |\n\nagentId: 2e588969',
    }],
  }),
}

function fallbackLocales(locales) {
  // Phase 1 deliberately has zero locale-file dependency. Remove any keys a parallel
  // wiring branch may add so these tests always exercise tWithFallback.
  delete locales.zh.subagentCard
  delete locales.en.subagentCard
  return locales
}

test('parseSubagentToolIdentity recognizes all provider subagent tools and rejects orchestrator/todo tools', () => {
  const expected = new Map([
    ['Agent', 'spawn'], ['Task', 'spawn'], ['multi_agent_v1', 'spawn'], ['invoke_subagent', 'spawn'],
    ['spawn_agent', 'spawn'], ['dispatch_subagent', 'spawn'], ['subagent', 'spawn'],
    ['SendMessage', 'message'], ['send_message', 'message'], ['send_input', 'message'],
    ['wait', 'wait'], ['wait_agent', 'wait'], ['TaskOutput', 'wait'],
    ['define_subagent', 'define'],
    ['manage_subagents', 'manage'], ['close_agent', 'manage'], ['resume_agent', 'manage'], ['TeamCreate', 'manage'],
    ['swarm', 'swarm'], ['run_workflow', 'swarm'],
  ])
  for (const [toolName, kind] of expected) {
    const identity = parseSubagentToolIdentity({ toolName, rawType: 'function_call' })
    assert.equal(identity.isSubagent, true, toolName)
    assert.equal(identity.kind, kind, toolName)
  }

  for (const toolName of [
    'TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskDelete', 'TaskList', 'TaskGet',
    'orchestrate_send', 'orchestrate_status', 'mcp__mindcraft-orchestrator__orchestrate_send',
    'mcp__github__Task', 'Bash', 'Read',
  ]) {
    assert.equal(isSubagentToolMessage({ toolName }), false, `${toolName} must not become a subagent card`)
  }

  const wrapped = parseSubagentToolIdentity({
    toolName: 'multi_agent_v1',
    rawType: 'collab_tool_call',
    text: JSON.stringify({ tool_name: 'spawn_agent', arguments: { agent_type: 'worker', prompt: 'Build' } }),
  })
  assert.deepEqual(wrapped, { isSubagent: true, toolName: 'spawn_agent', kind: 'spawn' })
  assert.deepEqual(unwrapSubagentArgs({
    toolName: 'multi_agent_v1',
    text: JSON.stringify({ tool_name: 'spawn_agent', arguments: { agent_type: 'worker', prompt: 'Build' } }),
  }), { agent_type: 'worker', prompt: 'Build' })
})

test('Claude Agent unwraps content-block reports, extracts agentId and normalizes rich task metadata', () => {
  const card = normalizeSubagentCard(CLAUDE_AGENT_MSG)
  assert.equal(card.kind, 'spawn')
  assert.equal(card.actionBadge, '派发子代理')
  assert.equal(card.roleLabel, '调研统一渲染')
  assert.equal(card.agentType, 'Explore')
  assert.equal(card.modelInfo.shortModel, 'sonnet-4')
  assert.equal(card.isBackground, true)
  assert.equal(card.agentId, '2e588969')
  assert.equal(card.agentIdShort, '2e588969')
  assert.match(card.promptMarkdown, /### \*\*审计目标\*\*/)
  assert.match(card.resultMarkdown, /## 调研报告/)
  assert.match(card.resultMarkdown, /\| Claude \| 通过 \|/)
  assert.doesNotMatch(card.resultMarkdown, /agentId:|\\n|\{\\?"content/)
  assert.doesNotMatch(card.singleLinePreview, /\*\*|`|file:\/\/|^#/)
  assert.match(card.singleLinePreview, /审计目标/)
  assert.ok(card.singleLinePreview.length <= 160)

  const task = normalizeSubagentCard({
    toolName: 'Task',
    text: JSON.stringify({ description: '实现测试', prompt: '运行测试', subagent_type: 'general-purpose' }),
    output: [{ type: 'text', text: '### 完成\n\n测试全部通过。' }],
  })
  assert.equal(task.kind, 'spawn')
  assert.equal(task.resultMarkdown, '### 完成\n\n测试全部通过。')

  const sdkStructured = normalizeSubagentCard({
    toolName: 'Agent',
    text: JSON.stringify({ description: 'SDK Agent', prompt: 'Research', isolation: 'worktree' }),
    tool_use_result: {
      status: 'completed', agentId: 'agent-sdk-123456',
      content: [{ type: 'text', text: '## SDK Report\n\nStructured result preserved.' }],
      totalToolUseCount: 3,
    },
  })
  assert.equal(sdkStructured.agentIdShort, 'k-123456')
  assert.equal(sdkStructured.workspaceMode, 'branch')
  assert.equal(sdkStructured.resultMarkdown, '## SDK Report\n\nStructured result preserved.')

  const sdkAsync = normalizeSubagentCard({
    toolName: 'Agent',
    text: JSON.stringify({ description: 'Async Agent', prompt: 'Research' }),
    toolUseResult: { status: 'async_launched', isAsync: true, agentId: 'agent-async-1', prompt: 'Research' },
  })
  assert.equal(sdkAsync.agentIdShort, 'async-1')
  assert.equal(sdkAsync.resultMarkdown, '', 'async launch metadata is not a final report')

  const teammateMessage = normalizeSubagentCard({
    toolName: 'SendMessage',
    text: JSON.stringify({ to: 'researcher', content: '请汇总 **最终结论**', summary: '汇总结论' }),
  })
  assert.equal(teammateMessage.kind, 'message')
  assert.equal(teammateMessage.roleLabel, 'researcher')
  assert.equal(teammateMessage.promptMarkdown, '请汇总 **最终结论**')
})

test('Codex spawn_agent/send_input/wait/close_agent normalize collab inputs and status maps', () => {
  const spawn = normalizeSubagentCard({
    toolName: 'spawn_agent', rawType: 'collab_tool_call', status: 'done',
    text: JSON.stringify({ agent_type: 'research', nickname: 'worker-a', message: '调查 **渲染** 管线' }),
    toolResultContent: JSON.stringify({ agent_id: 'agent-12345678abcd', nickname: 'worker-a' }),
  })
  assert.equal(spawn.kind, 'spawn')
  assert.equal(spawn.roleLabel, 'worker-a')
  assert.equal(spawn.agentType, 'research')
  assert.equal(spawn.agentIdShort, '5678abcd')
  assert.equal(spawn.resultMarkdown, '', 'metadata-only spawn response must not become a JSON report')
  assert.equal(spawn.singleLinePreview, '调查 渲染 管线')

  const message = normalizeSubagentCard({
    toolName: 'send_input', rawType: 'collab_tool_call',
    text: JSON.stringify({ receiver_thread_id: 'agent-abcdef123456', message: '请继续修复\n并补充测试' }),
    output: JSON.stringify({ status: 'sent' }),
  })
  assert.equal(message.kind, 'message')
  assert.equal(message.roleLabel, 'ef123456')
  assert.equal(message.promptMarkdown, '请继续修复\n并补充测试')

  const wait = normalizeSubagentCard({
    toolName: 'wait', rawType: 'collab_tool_call', status: 'done',
    text: JSON.stringify({ ids: ['agent-a', 'agent-b'] }),
    toolResultContent: JSON.stringify({
      status: {
        'agent-a': { nickname: '研究员', completed: '### 研究结论\n\n统一渲染可行。' },
        'agent-b': { nickname: '执行器', running: true },
      },
    }),
  })
  assert.equal(wait.kind, 'wait')
  assert.equal(wait.statusItems.length, 2)
  assert.equal(wait.statusItems[0].state, 'completed')
  assert.equal(wait.statusItems[0].label, '研究员')
  assert.equal(wait.statusItems[1].state, 'running')
  assert.match(wait.resultMarkdown, /### 研究员/)
  assert.match(wait.resultMarkdown, /统一渲染可行/)
  assert.doesNotMatch(wait.resultMarkdown, /\\n|\{\\?"status/)

  const close = normalizeSubagentCard({
    toolName: 'close_agent', rawType: 'collab_tool_call',
    text: JSON.stringify({ id: 'agent-abcdef123456' }),
    bashOutput: JSON.stringify({ status: 'closed' }),
  })
  assert.equal(close.kind, 'manage')
  assert.equal(close.roleLabel, 'ef123456')
  assert.equal(close.agentIdShort, 'ef123456')

  const multiAgent = normalizeSubagentCard({
    toolName: 'multi_agent_v1', rawType: 'function_call',
    text: JSON.stringify({ task: 'Codex worker', instructions: 'Inspect the stream', agent_type: 'worker', agent_model: 'gpt-5.2-codex' }),
  })
  assert.equal(multiAgent.kind, 'spawn')
  assert.equal(multiAgent.roleLabel, 'Codex worker')
  assert.equal(multiAgent.agentType, 'worker')
  assert.equal(multiAgent.modelInfo.shortModel, 'gpt-5.2-codex')
  assert.equal(multiAgent.promptMarkdown, 'Inspect the stream')

  const itemsAgent = normalizeSubagentCard({
    toolName: 'spawn_agent',
    text: JSON.stringify({ fork_context: true, items: [{ type: 'message', content: [{ type: 'input_text', text: 'Investigate items[] input' }] }] }),
  })
  assert.equal(itemsAgent.promptMarkdown, 'Investigate items[] input')
})

test('Antigravity invoke/define/send/manage/swarm/workflow support PascalCase inputs and metadata-only outputs', () => {
  const invoke = normalizeSubagentCard({
    toolName: 'invoke_subagent', rawType: 'function_call', status: 'done',
    text: JSON.stringify({ TypeName: 'research', Role: 'Tool Card Auditor', Prompt: 'Verify **MCP** cards', Model: 'gemini-4-carbon', Workspace: 'branch' }),
    toolResultContent: 'conversationId: sub-123',
  })
  assert.equal(invoke.kind, 'spawn')
  assert.equal(invoke.roleLabel, 'Tool Card Auditor')
  assert.equal(invoke.agentType, 'research')
  assert.equal(invoke.workspaceMode, 'branch')
  assert.equal(invoke.agentIdShort, 'sub-123')
  assert.equal(invoke.resultMarkdown, '')
  assert.equal(invoke.singleLinePreview, 'Verify MCP cards')

  const define = normalizeSubagentCard({
    toolName: 'define_subagent',
    text: JSON.stringify({ Name: 'Reviewer', Description: '代码审查员', SystemPrompt: '## 规则\n\n只报告已核实的问题。', EnableWriteTools: false }),
    toolResultContent: JSON.stringify({ conversationId: 'define-123456789', workspaceUris: ['file:///D:/workspace'] }),
  })
  assert.equal(define.kind, 'define')
  assert.equal(define.roleLabel, 'Reviewer')
  assert.match(define.promptMarkdown, /## 规则/)
  assert.equal(define.resultMarkdown, '')

  const send = normalizeSubagentCard({
    toolName: 'send_message',
    text: JSON.stringify({ Recipient: 'child-1', Message: 'wake up\n继续执行任务' }),
  })
  assert.equal(send.kind, 'message')
  assert.equal(send.roleLabel, 'child-1')
  assert.equal(send.promptMarkdown, 'wake up\n继续执行任务')

  const manage = normalizeSubagentCard({
    toolName: 'manage_subagents',
    text: JSON.stringify({ Action: 'list', ConversationIds: ['child-1'] }),
    toolResultContent: JSON.stringify({ subagents: [
      { conversationId: 'child-1', Role: '研究员', status: 'completed', result: '报告完成' },
      { conversationId: 'child-2', Role: '执行器', status: 'running' },
    ] }),
  })
  assert.equal(manage.kind, 'manage')
  assert.equal(manage.statusItems.length, 2)
  assert.equal(manage.statusItems[0].state, 'completed')
  assert.equal(manage.statusItems[1].state, 'running')

  const swarm = normalizeSubagentCard({
    toolName: 'swarm',
    text: JSON.stringify({ action: 'start', name: '发布集群', brief: '并行验证四家 Provider', tasks: [
      { title: 'Claude', prompt: '检查 Agent' },
      { title: 'Codex', prompt: '检查 wait' },
    ], n: 2, workspace: 'share' }),
  })
  assert.equal(swarm.kind, 'swarm')
  assert.equal(swarm.roleLabel, '发布集群')
  assert.match(swarm.promptMarkdown, /并行验证四家 Provider/)
  assert.match(swarm.promptMarkdown, /1\. \*\*Claude\*\*/)
  assert.equal(swarm.workspaceMode, 'share')

  const workflow = normalizeSubagentCard({
    toolName: 'run_workflow',
    text: JSON.stringify({ Description: '渲染回归', ScriptPath: 'D:/scripts/render.js', Args: { locale: 'zh-CN' } }),
  })
  assert.equal(workflow.kind, 'swarm')
  assert.equal(workflow.actionBadge, '工作流')
  assert.match(workflow.promptMarkdown, /渲染回归/)
  assert.match(workflow.promptMarkdown, /D:\/scripts\/render\.js/)
})

test('WorkBuddy Task/subagent/dispatch_subagent share Claude-like inputs but unwrap their own results', () => {
  for (const toolName of ['Task', 'subagent', 'dispatch_subagent']) {
    const card = normalizeSubagentCard({
      toolName, rawType: 'function_call', status: 'done',
      text: JSON.stringify({ description: 'WB 调研', prompt: '检查历史恢复', subagent_type: 'worker' }),
      toolResultContent: JSON.stringify({ Ok: { content: [{ type: 'text', text: JSON.stringify({ output: '## WB 报告\n\n恢复链路正常。', agent_id: 'wb-123456789' }) }] } }),
    })
    assert.equal(card.kind, 'spawn', toolName)
    assert.equal(card.roleLabel, 'WB 调研')
    assert.equal(card.agentIdShort, '23456789')
    assert.equal(card.resultMarkdown, '## WB 报告\n\n恢复链路正常。')
  }

  const singleTextObject = normalizeSubagentCard({
    toolName: 'Agent',
    text: JSON.stringify({ description: 'WB history', prompt: 'Restore output' }),
    toolResultContent: { type: 'text', text: '## 单对象输出\n\n历史报告已恢复。' },
  })
  assert.equal(singleTextObject.resultMarkdown, '## 单对象输出\n\n历史报告已恢复。')
})

test('WorkBuddy restored Agent message feeds normalizeSubagentCard with its full report', () => {
  const events = [
    transcriptRowToEvent({
      type: 'function_call', callId: 'agent-history-1', name: 'Agent',
      arguments: JSON.stringify({ description: '历史子代理', prompt: '检查返回链路', subagent_type: 'worker' }),
    }),
    transcriptRowToEvent({
      type: 'function_call_result', callId: 'agent-history-1', name: 'Agent', status: 'completed',
      output: { type: 'text', text: '## 历史报告\n\n**返回正文已完整恢复。**' },
    }),
  ]
  const messages = codebuddyEventsToMessages(events, { nextMsgId: () => 1 })
  assert.equal(messages.length, 1)
  assert.equal(messages[0].toolName, 'Agent')
  assert.equal(messages[0].toolResultContent, '## 历史报告\n\n**返回正文已完整恢复。**')
  const card = normalizeSubagentCard(messages[0])
  assert.equal(card.roleLabel, '历史子代理')
  assert.equal(card.promptMarkdown, '检查返回链路')
  assert.equal(card.resultMarkdown, '## 历史报告\n\n**返回正文已完整恢复。**')
})

test('result unwrapping handles nested JSON/content envelopes without exposing escaped JSON', () => {
  const wrapped = unwrapSubagentResult({
    toolResultContent: JSON.stringify({
      content: [{ type: 'text', text: JSON.stringify({ content: [{ type: 'text', text: '**最终报告**' }] }) }],
      isError: false,
    }),
  })
  assert.equal(wrapped.text, '**最终报告**')
  assert.equal(wrapped.isError, false)

  const metadata = normalizeSubagentCard({
    toolName: 'invoke_subagent',
    text: JSON.stringify({ Role: 'Research', Prompt: 'Inspect' }),
    toolResultContent: JSON.stringify({ conversationId: 'abc123456789', logAbsoluteUri: 'D:/log.txt', workspaceUris: ['D:/workspace'] }),
  })
  assert.equal(metadata.agentIdShort, 'c123456789'.slice(-8))
  assert.equal(metadata.resultMarkdown, '')
  assert.ok(metadata.rawDebug.output.includes('logAbsoluteUri'), 'metadata remains available only in opt-in raw debug')

  const error = normalizeSubagentCard({
    toolName: 'Task', status: 'done', text: JSON.stringify({ description: 'Failure', prompt: 'Fail' }),
    toolResultContent: JSON.stringify({ content: [{ type: 'text', text: '子代理权限不足' }], isError: true }),
  })
  assert.equal(error.isError, true)
  assert.equal(error.errorMessage, '子代理权限不足')
})

test('single-line preview is bounded and strips Markdown destinations', () => {
  const cleaned = stripMarkdownForSingleLine('### **标题** `code` [文件](file:///D:/a(b)/x.vue)\n> - 第二行')
  assert.equal(cleaned, '标题 code 文件 第二行')
  const long = normalizeSubagentCard({
    toolName: 'Agent',
    text: JSON.stringify({ description: 'Long', prompt: `**加粗**${'很长'.repeat(200)}` }),
  })
  assert.equal(long.singleLinePreview.length, 160)
  assert.doesNotMatch(long.singleLinePreview, /\*\*/)
})

test('ToolAgent SFC renders zh/en header and rich detail without locale-file or escaped-JSON dependency', async () => {
  const { checkStyle, checkTemplate, loadLocales, loadSfc, renderComponent } = await import('./helpers/sfc-ssr.mjs')
  const rel = 'packages/agent/src/components/agentCommon/components/messages/tools/ToolAgent.vue'
  const checked = checkTemplate(rel, 'tool-agent-tpl')
  checkStyle(checked.descriptor, checked.descriptor.filename, 'tool-agent-style')
  const subagentCardModule = await import('../packages/agent/src/components/agentCommon/components/messages/tools/subagentCard.mjs')
  const loaded = loadSfc(rel, 'tool-agent-ssr', {
    './subagentCard.mjs': subagentCardModule,
    '../../../render.js': { renderContent, sliceMarkdownAtSafeBoundary },
    '../../../composables/useRichMarkdownEnhancer.js': { useRichMarkdownEnhancer: () => ({}) },
  })
  const locales = fallbackLocales(loadLocales())

  const headerZh = await renderComponent(loaded.component, {
    msg: CLAUDE_AGENT_MSG, part: 'header', expanded: false,
  }, { locales, lang: 'zh' })
  assert.match(headerZh, /派发子代理/)
  assert.match(headerZh, /调研统一渲染/)
  assert.match(headerZh, /Explore/)
  assert.match(headerZh, /sonnet-4/)
  assert.match(headerZh, /后台运行/)
  assert.match(headerZh, /#2e588969/)
  assert.match(headerZh, /审计目标/)
  assert.doesNotMatch(headerZh, /\*\*审计目标\*\*|`ToolAgent|file:\/\/\//)

  const detailZh = await renderComponent(loaded.component, {
    msg: CLAUDE_AGENT_MSG, part: 'detail', expanded: true,
  }, { locales, lang: 'zh' })
  assert.match(detailZh, /任务指令/)
  assert.match(detailZh, /执行结果/)
  assert.match(detailZh, /<h3 class="md-h3"><strong>审计目标<\/strong><\/h3>/)
  assert.match(detailZh, /<code class="inline-code">ToolAgent\.vue<\/code>/)
  assert.match(detailZh, /<h2 class="md-h2">调研报告<\/h2>/)
  assert.match(detailZh, /<table/)
  assert.match(detailZh, /data-path-candidate=/)
  assert.match(detailZh, /原始数据/)
  assert.doesNotMatch(detailZh, /\\n|\{\\?"content|agentId: 2e588969/)

  const headerEn = await renderComponent(loaded.component, {
    msg: CLAUDE_AGENT_MSG, part: 'header', expanded: false,
  }, { locales, lang: 'en' })
  assert.match(headerEn, /Dispatch Subagent/)
  assert.match(headerEn, /Background/)
  const detailEn = await renderComponent(loaded.component, {
    msg: CLAUDE_AGENT_MSG,
  }, { locales, lang: 'en' })
  assert.match(detailEn, /Task instructions/)
  assert.match(detailEn, /Result/)
  assert.match(detailEn, /Raw data/)

  const agyDetail = await renderComponent(loaded.component, {
    msg: {
      toolName: 'invoke_subagent', status: 'done',
      text: JSON.stringify({ TypeName: 'research', Role: 'Auditor', Prompt: 'Verify cards' }),
      toolResultContent: 'conversationId: sub-123',
    },
    part: 'detail',
  }, { locales, lang: 'en' })
  assert.match(agyDetail, /#sub-123/)
  assert.doesNotMatch(agyDetail, /\{\\?"conversationId|conversationId:/, 'metadata-only output has no empty/raw JSON result block')
})

test('ToolAgent header performs zero Markdown work; detail renders prompt and result with safe size limit', async () => {
  const { loadLocales, loadSfc, renderComponent } = await import('./helpers/sfc-ssr.mjs')
  const subagentCardModule = await import('../packages/agent/src/components/agentCommon/components/messages/tools/subagentCard.mjs')
  const renderCalls = []
  const loaded = loadSfc('packages/agent/src/components/agentCommon/components/messages/tools/ToolAgent.vue', 'tool-agent-lazy', {
    './subagentCard.mjs': subagentCardModule,
    '../../../render.js': {
      renderContent(text, source) {
        renderCalls.push({ text, source })
        return renderContent(text, source)
      },
      sliceMarkdownAtSafeBoundary,
    },
    '../../../composables/useRichMarkdownEnhancer.js': { useRichMarkdownEnhancer: () => ({}) },
  })
  const locales = fallbackLocales(loadLocales())
  const header = await renderComponent(loaded.component, {
    msg: CLAUDE_AGENT_MSG, part: 'header', expanded: false,
  }, { locales, lang: 'zh' })
  assert.equal(renderCalls.length, 0, 'header must never invoke renderContent')
  assert.doesNotMatch(header, /<h3|md-h3|inline-code/)

  const detail = await renderComponent(loaded.component, {
    msg: CLAUDE_AGENT_MSG, part: 'detail', expanded: true,
  }, { locales, lang: 'zh' })
  assert.equal(renderCalls.length, 2, 'detail parses exactly the task prompt and returned report')
  assert.deepEqual(renderCalls.map(call => call.source), ['Agent:ToolAgent:prompt', 'Agent:ToolAgent:result'])
  assert.match(detail, /subagent-markdown-content agent-markdown/)

  renderCalls.length = 0
  const clamped = await renderComponent(loaded.component, {
    msg: {
      toolName: 'Task',
      text: JSON.stringify({ description: 'Clamp', prompt: Array.from({ length: 8 }, (_, i) => `指令行-${i + 1}`).join('\n') }),
      toolResultContent: Array.from({ length: 8 }, (_, i) => `结果行-${i + 1}`).join('\n'),
    },
    part: 'detail', expanded: true,
  }, { locales, lang: 'zh' })
  assert.equal(renderCalls.length, 2)
  assert.match(clamped, /subagent-markdown-content agent-markdown is-collapsed/)
  assert.match(clamped, /指令行-8/, 'ordinary collapsed prompt keeps the exact same full HTML')
  assert.match(clamped, /结果行-8/, 'ordinary collapsed result keeps the exact same full HTML')
  assert.match(clamped, /展开完整指令/)
  assert.match(clamped, /展开完整结果/)

  renderCalls.length = 0
  const hugePrompt = `### 长任务\n\n${'完整任务内容。\n'.repeat(2200)}TAIL_MUST_NOT_RENDER`
  await renderComponent(loaded.component, {
    msg: { toolName: 'Task', text: JSON.stringify({ description: 'Huge', prompt: hugePrompt }) },
    part: 'detail', expanded: true,
  }, { locales, lang: 'zh' })
  assert.equal(renderCalls.length, 1)
  assert.ok(renderCalls[0].text.length <= 12020)
  assert.doesNotMatch(renderCalls[0].text, /TAIL_MUST_NOT_RENDER/)
  assert.match(renderCalls[0].text, /…/)
})

test('ToolAgent SSR renders Codex wait as structured statuses plus readable report', async () => {
  const { loadLocales, loadSfc, renderComponent } = await import('./helpers/sfc-ssr.mjs')
  const subagentCardModule = await import('../packages/agent/src/components/agentCommon/components/messages/tools/subagentCard.mjs')
  const loaded = loadSfc('packages/agent/src/components/agentCommon/components/messages/tools/ToolAgent.vue', 'tool-agent-wait-ssr', {
    './subagentCard.mjs': subagentCardModule,
    '../../../render.js': { renderContent, sliceMarkdownAtSafeBoundary },
    '../../../composables/useRichMarkdownEnhancer.js': { useRichMarkdownEnhancer: () => ({}) },
  })
  const html = await renderComponent(loaded.component, {
    msg: {
      toolName: 'wait', rawType: 'collab_tool_call',
      text: JSON.stringify({ ids: ['agent-a', 'agent-b'] }),
      toolResultContent: JSON.stringify({ status: {
        'agent-a': { nickname: 'Researcher', completed: '## Report\n\nAll checks passed.' },
        'agent-b': { nickname: 'Worker', running: true },
      } }),
    },
    part: 'detail',
  }, { locales: fallbackLocales(loadLocales()), lang: 'en' })
  assert.match(html, /Wait for Subagents|subagent-detail-body/)
  assert.match(html, /Researcher/)
  assert.match(html, /Completed/)
  assert.match(html, /Worker/)
  assert.match(html, /Running/)
  assert.match(html, /<h2 class="md-h2">Report<\/h2>/)
  assert.doesNotMatch(html, /\\n|\{\\?"status/)
})

test('shared and Claude ToolMessageCard render subagent header/detail, deduplicate errors and preserve stageMode', async () => {
  const { loadLocales, loadSfc, renderComponent } = await import('./helpers/sfc-ssr.mjs')
  const { resolveToolMeta } = await import('../packages/agent/src/components/agentCommon/tools/toolMeta.js')
  const subagentCardModule = await import('../packages/agent/src/components/agentCommon/components/messages/tools/subagentCard.mjs')
  const fileChangeDiffModule = await import('../packages/agent/src/components/agentCommon/utils/fileChangeDiff.mjs')
  const { component: ToolAgent } = loadSfc(
    'packages/agent/src/components/agentCommon/components/messages/tools/ToolAgent.vue',
    'tool-agent-wired-detail',
    {
      './subagentCard.mjs': subagentCardModule,
      '../../../render.js': { renderContent, sliceMarkdownAtSafeBoundary },
      '../../../composables/useRichMarkdownEnhancer.js': { useRichMarkdownEnhancer: () => ({}) },
    },
  )
  const stub = { props: ['msg', 'icon', 'size', 'status', 'visible', 'card', 'part', 'expanded'], render: () => null }
  const { component: SharedCard } = loadSfc(
    'packages/agent/src/components/agentCommon/components/messages/ToolMessageCard.vue',
    'shared-subagent-card',
    {
      '../DiffModal.vue': stub,
      '../ToolIcon.vue': stub,
      '../ToolStatusBadge.vue': stub,
      '../../tools/toolMeta.js': { resolveToolMeta },
      '../../utils/helpers.js': { buildDiffLinesEnhanced: () => [] },
      '../../utils/fileChangeDiff.mjs': fileChangeDiffModule,
      '../../utils/taskPanelState.mjs': { isInlineCollapsibleTaskTool: () => false },
      './tools/orchestratorCard.mjs': { normalizeOrchestratorCard: () => null, shouldExpandOrchestratorCardByDefault: () => false },
      './tools/subagentCard.mjs': subagentCardModule,
      './tools/todoList.mjs': { formatTaskToolInlineSummary: () => '' },
      './tools/ToolWrite.vue': stub,
      './tools/ToolBash.vue': stub,
      './tools/ToolRead.vue': stub,
      './tools/ToolThinking.vue': stub,
      './tools/ToolTodo.vue': stub,
      './tools/ToolUpdatePlan.vue': stub,
      './tools/ToolWebSearch.vue': stub,
      './tools/ToolAskQuestion.vue': stub,
      './tools/ToolOrchestrator.vue': stub,
      './tools/ToolAgent.vue': ToolAgent,
      './tools/ToolGeneric.vue': stub,
    },
  )
  const { component: ClaudeCard } = loadSfc(
    'packages/agent/src/components/claudeCode/components/messages/ToolMessageCard.vue',
    'claude-subagent-card',
    {
      '../../../agentCommon/components/DiffModal.vue': stub,
      '../../../agentCommon/components/ToolIcon.vue': stub,
      '../../../agentCommon/components/ToolStatusBadge.vue': stub,
      '../../../agentCommon/tools/toolMeta.js': { resolveToolMeta },
      '../../../agentCommon/components/messages/tools/orchestratorCard.mjs': { normalizeOrchestratorCard: () => null, shouldExpandOrchestratorCardByDefault: () => false },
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
      '../../../agentCommon/components/messages/tools/ToolAgent.vue': ToolAgent,
      './tools/ToolGeneric.vue': stub,
    },
  )

  const locales = loadLocales()
  for (const [name, component] of [['shared', SharedCard], ['claude', ClaudeCard]]) {
    const collapsed = await renderComponent(component, {
      msg: { ...CLAUDE_AGENT_MSG, expanded: false },
    }, { locales, lang: 'zh' })
    assert.match(collapsed, /tool-kind-agent/, name)
    assert.match(collapsed, /subagent-header-bar/, name)
    assert.match(collapsed, /派发子代理/, name)
    assert.match(collapsed, /#2e588969/, name)
    assert.doesNotMatch(collapsed, /subagent-detail-body/, name)

    const expanded = await renderComponent(component, {
      msg: { ...CLAUDE_AGENT_MSG, expanded: true },
    }, { locales, lang: 'zh' })
    assert.match(expanded, /subagent-detail-body/, name)
    assert.match(expanded, /任务指令/, name)
    assert.match(expanded, /调研报告/, name)

    const staged = await renderComponent(component, {
      msg: { ...CLAUDE_AGENT_MSG, expanded: false }, stageMode: true,
    }, { locales, lang: 'zh' })
    assert.doesNotMatch(staged, /class="tool-header"/, `${name} stageMode keeps header hidden`)
    assert.match(staged, /msg-tool--stage/, name)
    assert.match(staged, /subagent-detail-body/, `${name} stageMode forces detail`)

    const error = await renderComponent(component, {
      msg: { ...CLAUDE_AGENT_MSG, status: 'error', toolError: '子代理失败', expanded: true },
    }, { locales, lang: 'zh' })
    assert.match(error, /tool-error/, name)
    assert.match(error, /subagent-error-banner/, name)
    assert.doesNotMatch(error, /tool-error-details/, `${name} must not duplicate the outer error disclosure`)
  }
})
