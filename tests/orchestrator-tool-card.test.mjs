import test from 'node:test'
import assert from 'node:assert/strict'
import {
  renderContent,
  sliceMarkdownAtSafeBoundary,
} from '../packages/agent/src/components/agentCommon/render.js'

import {
  ORCHESTRATOR_ACTIONS,
  buildOrchestratorPromptPreview,
  cleanOrchestratorErrorText,
  dispatchOrchestratorSessionJump,
  formatOrchestratorFileSize,
  formatOrchestratorRelativeTime,
  isOrchestratorToolMessage,
  normalizeOrchestratorCard,
  parseOrchestratorToolIdentity,
  resolveOrchestratorProviderMeta,
  shouldExpandOrchestratorCardByDefault,
  stripMarkdownForSingleLine,
  unwrapOrchestratorArgs,
  unwrapOrchestratorResult,
} from '../packages/agent/src/components/agentCommon/components/messages/tools/orchestratorCard.mjs'

test('parseOrchestratorToolIdentity recognizes all four provider MCP invocation envelopes and rejects non-orchestrator MCP tools', () => {
  // 1) Claude Code / WorkBuddy / Codex function_call format
  const ccSend = parseOrchestratorToolIdentity({
    toolName: 'mcp__mindcraft-orchestrator__orchestrate_send',
    rawType: 'function_call',
  })
  assert.equal(ccSend.isOrchestrator, true)
  assert.equal(ccSend.serverName, 'mindcraft-orchestrator')
  assert.equal(ccSend.toolName, ORCHESTRATOR_ACTIONS.SEND)
  assert.equal(ccSend.kind, 'send')
  assert.equal(ccSend.readonlyServer, false)

  // 2) Readonly recursion-guard server
  const roStatus = parseOrchestratorToolIdentity('mcp__mindcraft-orchestrator-readonly__orchestrate_status')
  assert.equal(roStatus.isOrchestrator, true)
  assert.equal(roStatus.serverName, 'mindcraft-orchestrator-readonly')
  assert.equal(roStatus.toolName, ORCHESTRATOR_ACTIONS.STATUS)
  assert.equal(roStatus.kind, 'status')
  assert.equal(roStatus.readonlyServer, true)

  // 3) Codex / Antigravity normalized mcp_tool_call with serverName + mcpToolName
  const mcpCall = parseOrchestratorToolIdentity({
    toolName: 'mcp_tool',
    rawType: 'mcp_tool_call',
    serverName: 'mindcraft-orchestrator',
    mcpToolName: 'orchestrate_delete_session',
  })
  assert.equal(mcpCall.isOrchestrator, true)
  assert.equal(mcpCall.kind, 'delete')

  // 4) Antigravity raw call_mcp_tool before transform unwrapping
  const agyRaw = parseOrchestratorToolIdentity({
    toolName: 'call_mcp_tool',
    text: JSON.stringify({
      ServerName: 'mindcraft-orchestrator',
      ToolName: 'orchestrate_rename_session',
      Arguments: { session: '8bcebtfl', title: '新标题' },
    }),
  })
  assert.equal(agyRaw.isOrchestrator, true)
  assert.equal(agyRaw.kind, 'rename')

  // 5) Slash format `mindcraft-orchestrator/<tool>`
  const slashFmt = parseOrchestratorToolIdentity('mindcraft-orchestrator/orchestrate_list_sessions')
  assert.equal(slashFmt.isOrchestrator, true)
  assert.equal(slashFmt.kind, 'list')

  // 6) Unrelated MCP tools must NOT match
  assert.equal(isOrchestratorToolMessage({
    toolName: 'mcp_tool',
    rawType: 'mcp_tool_call',
    serverName: 'github-mcp',
    mcpToolName: 'list_issues',
  }), false)
  assert.equal(isOrchestratorToolMessage('mcp__playwright__browser_click'), false)
  assert.equal(isOrchestratorToolMessage({ toolName: 'bash', rawType: 'command_execution' }), false)
})

test('resolveOrchestratorProviderMeta derives brand metadata dynamically from agentRegistry including synthetic 5th provider', () => {
  // Built-in providers from AGENT_DEFINITIONS
  const agy = resolveOrchestratorProviderMeta('antigravity')
  assert.equal(agy.known, true)
  assert.equal(agy.agentKey, 'antigravity')
  assert.equal(agy.label, 'Antigravity')
  assert.equal(agy.iconClass, 'agent-icon-antigravity')
  assert.equal('fontSize' in agy.iconStyle, false, 'strips fixed 18px fontSize for compact pill sizing')

  const wb = resolveOrchestratorProviderMeta('codebuddy')
  assert.equal(wb.known, true)
  assert.equal(wb.agentKey, 'codeBuddy')
  assert.equal(wb.label, 'WorkBuddy')
  assert.equal(wb.iconClass, 'agent-icon-workbuddy')

  // Synthetic 5th provider proves zero hardcoded provider list
  const customDefs = [
    {
      key: 'nebulaCode',
      name: 'Nebula Code',
      iconClass: 'agent-icon-nebula',
      iconStyle: { fontSize: '18px', color: '#38bdf8' },
      orchestration: { shortName: 'Nebula' },
      runtime: { provider: 'nebula' },
    },
  ]
  const customMeta = resolveOrchestratorProviderMeta('nebula', customDefs)
  assert.equal(customMeta.known, true)
  assert.equal(customMeta.agentKey, 'nebulaCode')
  assert.equal(customMeta.label, 'Nebula')
  assert.equal(customMeta.iconClass, 'agent-icon-nebula')
  assert.deepEqual(customMeta.iconStyle, { color: '#38bdf8' })
  assert.equal(customMeta.accentColor, '#38bdf8')
})

test('unwrapOrchestratorArgs and unwrapOrchestratorResult handle nested wrappers and Codex CallToolResult envelopes', () => {
  const args = unwrapOrchestratorArgs({
    toolName: 'call_mcp_tool',
    text: JSON.stringify({
      ServerName: 'mindcraft-orchestrator',
      ToolName: 'orchestrate_send',
      Arguments: JSON.stringify({ session: 'worker-a', prompt: '执行任务\n第二行', create: true }),
    }),
  })
  assert.deepEqual(args, { session: 'worker-a', prompt: '执行任务\n第二行', create: true })

  // Codex mcp_tool_call stores JSON.stringify(item.result) which wraps `{ content: [{ type: 'text', text }] }`
  const codexWrapped = unwrapOrchestratorResult({
    toolResultContent: JSON.stringify({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            sent: true,
            created: true,
            provider: 'codex',
            target: { title: 'Worker-A', chatKeyTail: 'ab12cd34' },
          }),
        },
      ],
      isError: false,
    }),
  })
  assert.equal(codexWrapped.hasResult, true)
  assert.equal(codexWrapped.mcpIsError, false)
  assert.equal(codexWrapped.data?.sent, true)
  assert.equal(codexWrapped.data?.target?.chatKeyTail, 'ab12cd34')
})

test('orchestrate_send normalizes streaming running state, create/queue/wait states, and multi-line prompt briefing preview', () => {
  const sevenLinePrompt = [
    '任务：重构会话编排卡片',
    '1. 解析四家 MCP 工具调用',
    '2. 动态读取 agentRegistry 图标',
    '3. 支持点击目标胶囊直接跳转',
    '4. 默认折叠超过 5 行的长指令',
    '5. 适配 Dark / Blue / Brown / Light 四套主题',
    '6. 补齐完整单元测试与 SSR 测试',
  ].join('\n')

  // Running state (no result yet)
  const runningCard = normalizeOrchestratorCard({
    toolName: 'mcp__mindcraft-orchestrator__orchestrate_send',
    status: 'running',
    text: JSON.stringify({
      session: '前端重构子会话',
      prompt: sevenLinePrompt,
      create: true,
      provider: 'antigravity',
      image_paths: ['D:/a.png', 'D:/b.png'],
      run_mode: 'auto',
    }),
  })
  assert.equal(runningCard.kind, 'send')
  assert.equal(runningCard.isRunning, true)
  assert.equal(runningCard.isCreated, true)
  assert.equal(runningCard.badgeKey, 'orchestratorCard.sendCreateBadge')
  assert.equal(runningCard.target.title, '前端重构子会话')
  assert.equal(runningCard.imageCount, 2)
  assert.equal(runningCard.autoNotify, true)
  assert.equal(runningCard.runModeInfo.labelKey, 'orchestratorCard.modeAuto')
  assert.equal(runningCard.promptPreview.truncated, true)
  assert.equal(runningCard.promptPreview.totalLines, 7)
  assert.equal(runningCard.footerKind, 'sending')
  assert.equal(shouldExpandOrchestratorCardByDefault(runningCard, { status: 'running' }), true)

  // Done queued state
  const queuedCard = normalizeOrchestratorCard({
    toolName: 'mcp_tool',
    rawType: 'mcp_tool_call',
    serverName: 'mindcraft-orchestrator',
    mcpToolName: 'orchestrate_send',
    status: 'done',
    text: JSON.stringify({ session: '8bcebtfl', prompt: '补充验证', when_busy: 'queue' }),
    toolResultContent: JSON.stringify({
      queued: true,
      position: 2,
      provider: 'claude',
      target: { title: '实现-性能优化与真Diff修复', chatKeyTail: '8bcebtfl' },
    }),
  })
  assert.equal(queuedCard.isQueued, true)
  assert.equal(queuedCard.queuePosition, 2)
  assert.equal(queuedCard.badgeKey, 'orchestratorCard.sendQueueBadge')
  assert.equal(queuedCard.footerKind, 'queued')
  assert.equal(queuedCard.target.title, '实现-性能优化与真Diff修复')
  assert.equal(queuedCard.target.chatKeyTail, '8bcebtfl')

  // Done wait:true completed state
  const waitDoneCard = normalizeOrchestratorCard({
    toolName: 'mcp__mindcraft-orchestrator__orchestrate_send',
    status: 'done',
    text: JSON.stringify({ session: '8bcebtfl', prompt: '快速检查', wait: true }),
    toolResultContent: JSON.stringify({
      sent: true,
      provider: 'codex',
      target: { title: 'Worker-Check', chatKeyTail: '8bcebtfl' },
      wait: { chatKey: 'codex-session-8bcebtfl', done: true, reason: 'completed' },
    }),
  })
  assert.equal(waitDoneCard.waitRequested, true)
  assert.equal(waitDoneCard.autoNotify, false)
  assert.equal(waitDoneCard.footerKind, 'waitCompleted')
})

test('orchestrate_status and orchestrate_list_sessions normalize single-session radar and multi-session table (collapsed by default)', () => {
  const nowMs = 1_800_000_000_000

  // Single-session status radar
  const singleStatus = normalizeOrchestratorCard({
    toolName: 'mcp_tool',
    rawType: 'mcp_tool_call',
    serverName: 'mindcraft-orchestrator-readonly',
    mcpToolName: 'orchestrate_status',
    status: 'done',
    text: JSON.stringify({ session: '8bcebtfl', provider: 'antigravity' }),
    toolResultContent: JSON.stringify({
      provider: 'antigravity',
      sessions: [
        {
          title: '实现-性能优化与真Diff修复',
          chatKeyTail: '8bcebtfl',
          running: true,
          resumeAllowed: true,
          updatedAt: nowMs - 120_000,
          fileSizeBytes: 2 * 1024 * 1024,
          queuedDispatches: 1,
          state: { runId: 'run-9', resultReceived: false, model: 'gemini-4-carbon' },
        },
      ],
    }),
  }, { nowMs })

  assert.equal(singleStatus.kind, 'status')
  assert.equal(singleStatus.readonlyServer, true)
  assert.equal(singleStatus.isSingleSessionStatus, true)
  assert.equal(singleStatus.singleSession.title, '实现-性能优化与真Diff修复')
  assert.equal(singleStatus.singleSession.running, true)
  assert.equal(singleStatus.singleSession.model, 'gemini-4-carbon')
  assert.equal(singleStatus.singleSession.sizeText, '2.0 MB')
  assert.equal(singleStatus.singleSession.queuedDispatches, 1)
  assert.deepEqual(singleStatus.singleSession.relativeTime, { kind: 'minutesAgo', count: 2 })
  assert.equal(shouldExpandOrchestratorCardByDefault(singleStatus, { status: 'done' }), false)

  // List sessions (`recent: true` cross-project)
  const listCard = normalizeOrchestratorCard({
    toolName: 'mcp__mindcraft-orchestrator__orchestrate_list_sessions',
    status: 'done',
    text: JSON.stringify({ recent: true }),
    toolResultContent: JSON.stringify({
      scope: 'recent-orchestrated',
      cwd: 'D:/workspace/main',
      count: 3,
      sessions: [
        {
          title: 'UI线',
          chatKey: 'antigravity-session-1111aaaa',
          chatKeyTail: '1111aaaa',
          provider: 'antigravity',
          project: 'mindcraft-agent',
          cwd: 'D:/workspace/main',
          running: true,
          updatedAt: nowMs - 15_000,
          fileSizeBytes: 512 * 1024,
        },
        {
          title: '主进程线',
          chatKey: 'codex-session-2222bbbb',
          chatKeyTail: '2222bbbb',
          provider: 'codex',
          project: 'mindcraft-core',
          cwd: 'D:/workspace/core',
          running: true,
          updatedAt: nowMs - 3_600_000,
          fileSizeBytes: 1536 * 1024,
        },
        {
          title: '文档归档',
          chatKey: 'session-3333cccc',
          chatKeyTail: '3333cccc',
          provider: 'claude',
          project: 'mindcraft-docs',
          cwd: 'D:/workspace/docs',
          running: false,
          updatedAt: nowMs - 86_400_000 * 2,
          fileSizeBytes: 820,
        },
      ],
    }),
  }, { nowMs })

  assert.equal(listCard.kind, 'list')
  assert.equal(listCard.isRecentScope, true)
  assert.equal(listCard.totalCount, 3)
  assert.equal(listCard.runningCount, 2)
  assert.equal(listCard.sessions[0].sizeText, '512 KB')
  assert.equal(listCard.sessions[1].sizeText, '1.5 MB')
  assert.equal(listCard.sessions[2].sizeText, '820 B')
  assert.equal(shouldExpandOrchestratorCardByDefault(listCard, { status: 'done' }), false)
})

test('orchestrate_rename_session, orchestrate_delete_session, and orchestrate_stop normalize single-line compact cards', () => {
  // Rename
  const renameCard = normalizeOrchestratorCard({
    toolName: 'mcp__mindcraft-orchestrator__orchestrate_rename_session',
    status: 'done',
    text: JSON.stringify({ session: '8cijqvu8', title: '调研-AGY会话名覆盖', provider: 'antigravity' }),
    toolResultContent: JSON.stringify({
      renamed: true,
      provider: 'antigravity',
      previousTitle: '未命名会话',
      target: { title: '调研-AGY会话名覆盖', chatKeyTail: '8cijqvu8' },
      note: '改名已生效',
    }),
  })
  assert.equal(renameCard.kind, 'rename')
  assert.equal(renameCard.previousTitle, '未命名会话')
  assert.equal(renameCard.newTitle, '调研-AGY会话名覆盖')
  assert.equal(renameCard.target.chatKeyTail, '8cijqvu8')
  assert.equal(shouldExpandOrchestratorCardByDefault(renameCard, { status: 'done' }), false)

  // Delete (exact payload from the user's screenshot!)
  const deleteCard = normalizeOrchestratorCard({
    toolName: 'mcp_tool',
    rawType: 'mcp_tool_call',
    serverName: 'mindcraft-orchestrator',
    mcpToolName: 'orchestrate_delete_session',
    status: 'done',
    text: JSON.stringify({ confirm: true, provider: 'antigravity', session: 'lggtcv97' }),
    toolResultContent: JSON.stringify({
      deleted: true,
      provider: 'antigravity',
      target: { title: '微调-左侧项目柔和动画', chatKeyTail: 'lggtcv97' },
      transcriptFileDeleted: true,
      registryRemoved: true,
      note: '删除已执行（与控制台面板删除同链路，不可恢复）：transcript 文件、会话库记录、编排登记表与各窗口会话行已清理',
    }),
  })
  assert.equal(deleteCard.kind, 'delete')
  assert.equal(deleteCard.deleted, true)
  assert.equal(deleteCard.deletedTitle, '微调-左侧项目柔和动画')
  assert.equal(deleteCard.chatKeyTail, 'lggtcv97')
  assert.equal(deleteCard.transcriptFileDeleted, true)
  assert.equal(deleteCard.registryRemoved, true)
  assert.equal(shouldExpandOrchestratorCardByDefault(deleteCard, { status: 'done' }), false)

  // Stop (stopped vs not-running)
  const stopCard = normalizeOrchestratorCard({
    toolName: 'mcp__mindcraft-orchestrator__orchestrate_stop',
    status: 'done',
    text: JSON.stringify({ session: '8bcebtfl', provider: 'codex' }),
    toolResultContent: JSON.stringify({
      stopped: true,
      target: { title: 'Worker-Build', chatKeyTail: '8bcebtfl' },
      clearedQueue: 2,
    }),
  })
  assert.equal(stopCard.kind, 'stop')
  assert.equal(stopCard.stopVerdict, 'stopped')
  assert.equal(stopCard.clearedQueue, 2)
  assert.equal(shouldExpandOrchestratorCardByDefault(stopCard, { status: 'done' }), false)

  const idleStopCard = normalizeOrchestratorCard({
    toolName: 'mcp__mindcraft-orchestrator__orchestrate_stop',
    status: 'done',
    text: JSON.stringify({ session: 'Worker-Idle', provider: 'claude' }),
    toolResultContent: JSON.stringify({ stopped: false, reason: 'not-running' }),
  })
  assert.equal(idleStopCard.stopVerdict, 'notRunning')
  assert.equal(idleStopCard.target.title, 'Worker-Idle')
})

test('error detection handles outer error status, MCP isError:true, structured JSON error+candidates, and plain error text', () => {
  assert.equal(
    cleanOrchestratorErrorText('Error: MCP error -32603: Tool execution failed: 未找到会话 "ghost-worker"'),
    '未找到会话 "ghost-worker"',
  )

  // Structured ambiguous error returned inside MCP CallToolResult even if outer CLI status is 'done'
  const ambiguousErr = normalizeOrchestratorCard({
    toolName: 'mcp_tool',
    rawType: 'mcp_tool_call',
    serverName: 'mindcraft-orchestrator',
    mcpToolName: 'orchestrate_send',
    status: 'done',
    text: JSON.stringify({ session: '优化', prompt: '继续' }),
    toolResultContent: JSON.stringify({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            error: '前缀 "优化" 命中 2 个会话，请提供更长前缀',
            hint: '请用更完整标题或尾号',
            candidates: [
              { title: '优化-首屏耗时', chatKeyTail: 'aaaa1111', running: true },
              { title: '优化-内存占用', chatKeyTail: 'bbbb2222', running: false },
            ],
          }),
        },
      ],
      isError: true,
    }),
  })
  assert.equal(ambiguousErr.isError, true)
  assert.equal(ambiguousErr.errorMessage, '前缀 "优化" 命中 2 个会话，请提供更长前缀')
  assert.equal(ambiguousErr.errorHint, '请用更完整标题或尾号')
  assert.equal(ambiguousErr.errorCandidates.length, 2)
  assert.equal(shouldExpandOrchestratorCardByDefault(ambiguousErr, { status: 'done' }), true)

  // Plain text error when outer status is 'done' (e.g. WB / AGY returning `textResult('未找到会话...', true)`)
  const plainErr = normalizeOrchestratorCard({
    toolName: 'mcp__mindcraft-orchestrator__orchestrate_stop',
    status: 'done',
    text: JSON.stringify({ session: 'missing' }),
    toolResultContent: '未找到会话 "missing"',
  })
  assert.equal(plainErr.isError, true)
  assert.equal(plainErr.errorMessage, '未找到会话 "missing"')
  assert.equal(shouldExpandOrchestratorCardByDefault(plainErr, { status: 'done' }), true)
})

test('dispatchOrchestratorSessionJump emits mindcraft-jump-to-session CustomEvent with normalized target detail', () => {
  const events = []
  const fakeWindow = {
    dispatchEvent(ev) {
      events.push({ type: ev.type, detail: ev.detail })
      return true
    },
  }
  const ok = dispatchOrchestratorSessionJump({
    agentKey: 'antigravity',
    provider: 'antigravity',
    title: '实现-性能优化与真Diff修复',
    chatKeyTail: '8bcebtfl',
    cwd: 'D:/workspace',
  }, fakeWindow)
  assert.equal(ok, true)
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'mindcraft-jump-to-session')
  assert.deepEqual(events[0].detail, {
    agentKey: 'antigravity',
    provider: 'antigravity',
    title: '实现-性能优化与真Diff修复',
    chatKeyTail: '8bcebtfl',
    cwd: 'D:/workspace',
  })

  // Empty target should not dispatch
  assert.equal(dispatchOrchestratorSessionJump({}, fakeWindow), false)
  assert.equal(events.length, 1)
})

test('stripMarkdownForSingleLine removes Markdown markers without exposing link destinations', () => {
  const cleaned = stripMarkdownForSingleLine(
    '### 修复 **会话** `MD` [Tool.vue](file:///D:/workspace/Tool.vue)\n> - 完成 __统一__ 渲染',
  )
  assert.equal(cleaned, '修复 会话 MD Tool.vue 完成 统一 渲染')
  assert.doesNotMatch(cleaned, /file:\/\/|\*\*|`|^#/)

  const nestedPath = stripMarkdownForSingleLine('[组件](file:///D:/a(b)/Tool.vue) 与 ~~旧文案~~')
  assert.equal(nestedPath, '组件 与 旧文案')

  const card = normalizeOrchestratorCard({
    toolName: 'mcp__mindcraft-orchestrator__orchestrate_send',
    text: JSON.stringify({ session: 'worker', prompt: '## **加粗标题**\n使用 `renderContent`' }),
  })
  assert.equal(card.singleLinePrompt, '加粗标题 使用 renderContent')
})

test('formatting helpers format file sizes, relative timestamps, and prompt previews cleanly', () => {
  assert.equal(formatOrchestratorFileSize(0), '')
  assert.equal(formatOrchestratorFileSize(512), '512 B')
  assert.equal(formatOrchestratorFileSize(1536), '1.5 KB')
  assert.equal(formatOrchestratorFileSize(2 * 1024 * 1024), '2.0 MB')

  const baseNow = Date.UTC(2026, 11, 22, 12, 0, 0)
  assert.deepEqual(formatOrchestratorRelativeTime(baseNow - 10_000, baseNow), { kind: 'justNow', count: 0 })
  assert.deepEqual(formatOrchestratorRelativeTime(baseNow - 5 * 60_000, baseNow), { kind: 'minutesAgo', count: 5 })
  assert.deepEqual(formatOrchestratorRelativeTime(baseNow - 3 * 3_600_000, baseNow), { kind: 'hoursAgo', count: 3 })
  assert.deepEqual(formatOrchestratorRelativeTime(baseNow - 4 * 86_400_000, baseNow), { kind: 'daysAgo', count: 4 })

  const shortPreview = buildOrchestratorPromptPreview('单行简短指令')
  assert.equal(shortPreview.truncated, false)
  assert.equal(shortPreview.previewText, '单行简短指令')
})

test('ToolOrchestrator SFC compiles cleanly and renders all 6 orchestration cards across zh and en', async () => {
  const { checkStyle, checkTemplate, loadLocales, loadSfc, renderComponent } = await import('./helpers/sfc-ssr.mjs')
  const rel = 'packages/agent/src/components/agentCommon/components/messages/tools/ToolOrchestrator.vue'
  const checked = checkTemplate(rel, 'tool-orchestrator-tpl')
  checkStyle(checked.descriptor, checked.descriptor.filename, 'tool-orchestrator-style')

  const orchestratorCardModule = await import(
    '../packages/agent/src/components/agentCommon/components/messages/tools/orchestratorCard.mjs'
  )
  const loaded = loadSfc(rel, 'tool-orchestrator-ssr', {
    './orchestratorCard.mjs': orchestratorCardModule,
    '../../../render.js': { renderContent, sliceMarkdownAtSafeBoundary },
    '../../../composables/useRichMarkdownEnhancer.js': { useRichMarkdownEnhancer: () => ({}) },
  })
  const locales = loadLocales()

  // 1) orchestrate_send (header + detail with multi-line clamping)
  const sendMsg = {
    role: 'tool',
    toolName: 'mcp__mindcraft-orchestrator__orchestrate_send',
    status: 'done',
    text: JSON.stringify({
      session: '子会话-UI',
      prompt: '第一行\n第二行\n第三行\n第四行\n第五行\n第六行隐藏\n第七行隐藏',
      create: true,
      provider: 'antigravity',
      image_paths: ['D:/mock.png'],
    }),
    toolResultContent: JSON.stringify({
      sent: true,
      created: true,
      provider: 'antigravity',
      target: { title: '子会话-UI', chatKeyTail: '9xyz1234' },
    }),
  }
  const sendHeaderZh = await renderComponent(loaded.component, { msg: sendMsg, part: 'header' }, { locales, lang: 'zh' })
  assert.match(sendHeaderZh, /会话编排 · 新建并派发/)
  assert.match(sendHeaderZh, /agent-icon-antigravity/)
  assert.match(sendHeaderZh, /Antigravity/)
  assert.match(sendHeaderZh, /子会话-UI/)
  assert.match(sendHeaderZh, /#9xyz1234/)
  assert.match(sendHeaderZh, /附带 1 张图/)

  const sendDetailZh = await renderComponent(loaded.component, { msg: sendMsg, part: 'detail' }, { locales, lang: 'zh' })
  assert.match(sendDetailZh, /第一行/)
  assert.match(sendDetailZh, /第七行隐藏/, 'collapsed briefing reuses the same full HTML; CSS owns visual clamping')
  assert.match(sendDetailZh, /orch-briefing-content agent-markdown is-collapsed/)
  assert.match(sendDetailZh, /展开完整指令（共 7 行）/)
  assert.match(sendDetailZh, /已新建目标子会话并送达指令，后台并行执行中/)

  const sendHeaderEn = await renderComponent(loaded.component, { msg: sendMsg, part: 'header' }, { locales, lang: 'en' })
  assert.match(sendHeaderEn, /Orchestrate · New &amp; Dispatch|Orchestrate · New & Dispatch/)

  // 2) orchestrate_delete_session (single-line strikethrough card replacing 18-line raw JSON)
  const deleteMsg = {
    role: 'tool',
    toolName: 'mcp_tool',
    rawType: 'mcp_tool_call',
    serverName: 'mindcraft-orchestrator',
    mcpToolName: 'orchestrate_delete_session',
    status: 'done',
    text: JSON.stringify({ confirm: true, provider: 'antigravity', session: 'lggtcv97' }),
    toolResultContent: JSON.stringify({
      deleted: true,
      provider: 'antigravity',
      target: { title: '微调-左侧项目柔和动画', chatKeyTail: 'lggtcv97' },
      transcriptFileDeleted: true,
      registryRemoved: true,
    }),
  }
  const delHeaderZh = await renderComponent(loaded.component, { msg: deleteMsg, part: 'header' }, { locales, lang: 'zh' })
  assert.match(delHeaderZh, /清理会话/)
  assert.match(delHeaderZh, /orch-deleted-title[^>]*>微调-左侧项目柔和动画</)
  assert.match(delHeaderZh, /#lggtcv97/)
  assert.match(delHeaderZh, /已清理转录与记录/)

  // 3) orchestrate_status & orchestrate_list_sessions (radar header + structured rows)
  const statusMsg = {
    role: 'tool',
    toolName: 'mcp_tool',
    rawType: 'mcp_tool_call',
    serverName: 'mindcraft-orchestrator-readonly',
    mcpToolName: 'orchestrate_status',
    status: 'done',
    text: JSON.stringify({ session: '8bcebtfl' }),
    toolResultContent: JSON.stringify({
      provider: 'antigravity',
      sessions: [
        {
          title: '实现-性能优化与真Diff修复',
          chatKeyTail: '8bcebtfl',
          running: true,
          fileSizeBytes: 2097152,
          state: { model: 'gemini-4-carbon' },
        },
      ],
    }),
  }
  const statusHeaderZh = await renderComponent(loaded.component, { msg: statusMsg, part: 'header' }, { locales, lang: 'zh' })
  assert.match(statusHeaderZh, /会话态势/)
  assert.match(statusHeaderZh, /实现-性能优化与真Diff修复/)
  assert.match(statusHeaderZh, /运行中/)
  assert.match(statusHeaderZh, /gemini-4-carbon/)
  assert.match(statusHeaderZh, /2\.0 MB/)

  const statusDetailZh = await renderComponent(loaded.component, { msg: statusMsg, part: 'detail' }, { locales, lang: 'zh' })
  assert.match(statusDetailZh, /orch-radar-row/)
  assert.match(statusDetailZh, /#8bcebtfl/)

  // 4) orchestrate_rename_session & orchestrate_stop
  const renameMsg = {
    role: 'tool',
    toolName: 'mcp__mindcraft-orchestrator__orchestrate_rename_session',
    status: 'done',
    text: JSON.stringify({ session: 'old', title: '新名字' }),
    toolResultContent: JSON.stringify({
      renamed: true,
      provider: 'codebuddy',
      previousTitle: '旧名字',
      target: { title: '新名字', chatKeyTail: 'wb123456' },
    }),
  }
  const renameHeaderZh = await renderComponent(loaded.component, { msg: renameMsg, part: 'header' }, { locales, lang: 'zh' })
  assert.match(renameHeaderZh, /会话改名/)
  assert.match(renameHeaderZh, /WorkBuddy/)
  assert.match(renameHeaderZh, /旧名字/)
  assert.match(renameHeaderZh, /新名字/)

  const stopMsg = {
    role: 'tool',
    toolName: 'mcp__mindcraft-orchestrator__orchestrate_stop',
    status: 'done',
    text: JSON.stringify({ session: 'worker-x' }),
    toolResultContent: JSON.stringify({
      stopped: true,
      target: { title: 'Worker-X', chatKeyTail: 'cx998877' },
    }),
  }
  const stopHeaderZh = await renderComponent(loaded.component, { msg: stopMsg, part: 'header' }, { locales, lang: 'zh' })
  assert.match(stopHeaderZh, /中止会话/)
  assert.match(stopHeaderZh, /Worker-X/)
  assert.match(stopHeaderZh, /已中止/)
})

test('ToolOrchestrator header performs zero Markdown work and detail renders rich prompt HTML', async () => {
  const { loadLocales, loadSfc, renderComponent } = await import('./helpers/sfc-ssr.mjs')
  const orchestratorCardModule = await import(
    '../packages/agent/src/components/agentCommon/components/messages/tools/orchestratorCard.mjs'
  )
  const renderCalls = []
  const loaded = loadSfc(
    'packages/agent/src/components/agentCommon/components/messages/tools/ToolOrchestrator.vue',
    'tool-orchestrator-lazy-markdown',
    {
      './orchestratorCard.mjs': orchestratorCardModule,
      '../../../render.js': {
        renderContent(text, source) {
          renderCalls.push({ text, source })
          return renderContent(text, source)
        },
        sliceMarkdownAtSafeBoundary,
      },
      '../../../composables/useRichMarkdownEnhancer.js': { useRichMarkdownEnhancer: () => ({}) },
    },
  )
  const prompt = [
    '### **加粗指令**',
    '使用 `renderContent` 修改 [ToolOrchestrator.vue](file:///D:/workspace/ToolOrchestrator.vue)',
    ...Array.from({ length: 6 }, (_, i) => `${i + 1}. 执行步骤-${i + 1}`),
    '末尾内容-CSS_CLAMPED_BUT_PRESENT',
  ].join('\n')
  const msg = {
    role: 'tool',
    toolName: 'mcp__mindcraft-orchestrator__orchestrate_send',
    status: 'done',
    text: JSON.stringify({ session: 'worker', prompt }),
  }
  const locales = loadLocales()
  const header = await renderComponent(loaded.component, {
    msg, part: 'header', expanded: false,
  }, { locales })
  assert.equal(renderCalls.length, 0, 'collapsed card header never invokes the Markdown renderer')
  assert.doesNotMatch(header, /\*\*加粗指令\*\*|`renderContent`|file:\/\/\//)
  assert.match(header, /加粗指令/)

  const detail = await renderComponent(loaded.component, {
    msg, part: 'detail', expanded: true,
  }, { locales })
  assert.equal(renderCalls.length, 1, 'Markdown work starts only when the detail card is mounted')
  assert.match(detail, /orch-briefing-content agent-markdown is-collapsed/)
  assert.match(detail, /<h3 class="md-h3"><strong>加粗指令<\/strong><\/h3>/)
  assert.match(detail, /<code class="inline-code">renderContent<\/code>/)
  assert.match(detail, /data-path-candidate=/)
  assert.match(detail, /末尾内容-CSS_CLAMPED_BUT_PRESENT/, 'collapsed and expanded prompt share full source HTML')
})

test('shared and Claude ToolMessageCard wire ToolOrchestrator with default collapse policy and applyToolResult parity', async () => {
  const { checkStyle, checkTemplate, loadLocales, loadSfc, read, renderComponent } = await import('./helpers/sfc-ssr.mjs')
  const { resolveToolMeta } = await import('../packages/agent/src/components/agentCommon/tools/toolMeta.js')
  const { applyToolResult, buildDiffLinesEnhanced } = await import('../packages/agent/src/components/agentCommon/utils/helpers.js')
  const fileChangeDiffModule = await import('../packages/agent/src/components/agentCommon/utils/fileChangeDiff.mjs')
  const { isInlineCollapsibleTaskTool } = await import('../packages/agent/src/components/agentCommon/utils/taskPanelState.mjs')
  const { formatTaskToolInlineSummary } = await import('../packages/agent/src/components/agentCommon/components/messages/tools/todoList.mjs')
  const orchestratorCardModule = await import('../packages/agent/src/components/agentCommon/components/messages/tools/orchestratorCard.mjs')
  const subagentCardModule = await import('../packages/agent/src/components/agentCommon/components/messages/tools/subagentCard.mjs')

  // Guard: zero hardcoded provider names in shared orchestrator card implementation
  const parserSrc = read('packages/agent/src/components/agentCommon/components/messages/tools/orchestratorCard.mjs')
  const sfcSrc = read('packages/agent/src/components/agentCommon/components/messages/tools/ToolOrchestrator.vue')
  assert.doesNotMatch(
    parserSrc + '\n' + sfcSrc,
    /\b(claude|claudeCode|codex|codeX|antigravity|codebuddy|codeBuddy|workbuddy)\b/i,
    'shared orchestrator card files must contain zero hardcoded provider identifiers',
  )

  for (const rel of [
    'packages/agent/src/components/agentCommon/components/messages/ToolMessageCard.vue',
    'packages/agent/src/components/claudeCode/components/messages/ToolMessageCard.vue',
  ]) {
    const checked = checkTemplate(rel, `orch-card-check-${rel.includes('claudeCode') ? 'cc' : 'shared'}`)
    checkStyle(checked.descriptor, checked.descriptor.filename, `orch-style-check-${rel.includes('claudeCode') ? 'cc' : 'shared'}`)
  }

  const locales = loadLocales()
  const stub = { props: ['msg', 'icon', 'size', 'status', 'visible'], render: () => null }
  const { component: ToolOrchestrator } = loadSfc(
    'packages/agent/src/components/agentCommon/components/messages/tools/ToolOrchestrator.vue',
    'orch-sub-card',
    {
      './orchestratorCard.mjs': orchestratorCardModule,
      '../../../render.js': { renderContent, sliceMarkdownAtSafeBoundary },
      '../../../composables/useRichMarkdownEnhancer.js': { useRichMarkdownEnhancer: () => ({}) },
    },
  )

  const { component: SharedCard } = loadSfc(
    'packages/agent/src/components/agentCommon/components/messages/ToolMessageCard.vue',
    'shared-orch-card',
    {
      '../DiffModal.vue': stub,
      '../ToolIcon.vue': stub,
      '../ToolStatusBadge.vue': { props: ['status'], render() { return null } },
      '../../tools/toolMeta.js': { resolveToolMeta },
      '../../utils/helpers.js': { buildDiffLinesEnhanced },
      '../../utils/fileChangeDiff.mjs': fileChangeDiffModule,
      '../../utils/taskPanelState.mjs': { isInlineCollapsibleTaskTool },
      './tools/orchestratorCard.mjs': orchestratorCardModule,
      './tools/subagentCard.mjs': subagentCardModule,
      './tools/todoList.mjs': { formatTaskToolInlineSummary },
      './tools/ToolWrite.vue': stub,
      './tools/ToolBash.vue': stub,
      './tools/ToolRead.vue': stub,
      './tools/ToolThinking.vue': stub,
      './tools/ToolTodo.vue': stub,
      './tools/ToolUpdatePlan.vue': stub,
      './tools/ToolWebSearch.vue': stub,
      './tools/ToolAskQuestion.vue': stub,
      './tools/ToolOrchestrator.vue': ToolOrchestrator,
      './tools/ToolAgent.vue': stub,
      './tools/ToolGeneric.vue': stub,
    },
  )

  const { component: ClaudeCard } = loadSfc(
    'packages/agent/src/components/claudeCode/components/messages/ToolMessageCard.vue',
    'claude-orch-card',
    {
      '../../../agentCommon/components/DiffModal.vue': stub,
      '../../../agentCommon/components/ToolIcon.vue': stub,
      '../../../agentCommon/components/ToolStatusBadge.vue': { props: ['status'], render() { return null } },
      '../../../agentCommon/tools/toolMeta.js': { resolveToolMeta },
      '../../../agentCommon/components/messages/tools/orchestratorCard.mjs': orchestratorCardModule,
      '../../../agentCommon/components/messages/tools/subagentCard.mjs': subagentCardModule,
      '../../../agentCommon/components/messages/tools/todoList.mjs': { formatTaskToolInlineSummary },
      '../../../agentCommon/utils/taskPanelState.mjs': { isInlineCollapsibleTaskTool },
      './tools/ToolWrite.vue': stub,
      './tools/ToolBash.vue': stub,
      './tools/ToolRead.vue': stub,
      './tools/ToolThinking.vue': stub,
      './tools/ToolPlan.vue': stub,
      './tools/ToolTodo.vue': stub,
      '../../../agentCommon/components/messages/tools/ToolAskQuestion.vue': stub,
      '../../../agentCommon/components/messages/tools/ToolOrchestrator.vue': ToolOrchestrator,
      './tools/ToolPowerShell.vue': stub,
      '../../../agentCommon/components/messages/tools/ToolAgent.vue': stub,
      './tools/ToolGeneric.vue': stub,
    },
  )

  // 1) Antigravity / Codex delete card initialized with expanded:true must render compact single-line collapsed by default!
  const agyDeleteMsg = {
    role: 'tool',
    toolName: 'mcp_tool',
    rawType: 'mcp_tool_call',
    serverName: 'mindcraft-orchestrator',
    mcpToolName: 'orchestrate_delete_session',
    status: 'done',
    expanded: true,
    text: JSON.stringify({ confirm: true, provider: 'antigravity', session: 'lggtcv97' }),
    toolResultContent: JSON.stringify({
      deleted: true,
      provider: 'antigravity',
      target: { title: '微调-左侧项目柔和动画', chatKeyTail: 'lggtcv97' },
      transcriptFileDeleted: true,
      registryRemoved: true,
    }),
  }
  const agyDeleteHtml = await renderComponent(SharedCard, { msg: agyDeleteMsg }, { locales })
  assert.match(agyDeleteHtml, /tool-kind-orchestrator/)
  assert.match(agyDeleteHtml, /清理会话/)
  assert.match(agyDeleteHtml, /微调-左侧项目柔和动画/)
  assert.doesNotMatch(agyDeleteHtml, /class="tool-detail"/, 'delete card stays single-line collapsed by default')

  // 2) Claude Code live/history applyToolResult populates toolResultContent and expands orchestrate_send by default!
  const claudeMessages = [
    {
      id: 1,
      role: 'tool',
      toolUseId: 'toolu_orch_1',
      toolName: 'mcp__mindcraft-orchestrator__orchestrate_send',
      status: 'running',
      expanded: false,
      text: JSON.stringify({ session: 'Worker-Claude', prompt: '执行核心重构任务', create: true, provider: 'claude' }),
    },
  ]
  applyToolResult(
    claudeMessages,
    'toolu_orch_1',
    [{ type: 'text', text: JSON.stringify({ sent: true, created: true, provider: 'claude', target: { title: 'Worker-Claude', chatKeyTail: 'cc889900' } }) }],
    false,
    {
      inferToolFailureFromText: () => false,
      isBashTool: () => false,
      isReadTool: () => false,
      isWriteTool: () => false,
      isEditTool: () => false,
    },
  )
  assert.match(claudeMessages[0].toolResultContent, /"sent":true/)
  const claudeSendHtml = await renderComponent(ClaudeCard, { msg: claudeMessages[0] }, { locales })
  assert.match(claudeSendHtml, /tool-kind-orchestrator/)
  assert.match(claudeSendHtml, /会话编排 · 新建并派发/)
  assert.match(claudeSendHtml, /执行核心重构任务/, 'send card expands briefing box by default even in Claude Code')
  assert.match(claudeSendHtml, /#cc889900/)

  // 3) Error inside MCP result switches outer card class to tool-error and auto-expands error banner
  const mcpErrMsg = {
    role: 'tool',
    toolName: 'mcp_tool',
    rawType: 'mcp_tool_call',
    serverName: 'mindcraft-orchestrator',
    mcpToolName: 'orchestrate_stop',
    status: 'done',
    expanded: false,
    text: JSON.stringify({ session: 'non-existent' }),
    toolResultContent: '未找到会话 "non-existent"',
  }
  const errHtml = await renderComponent(SharedCard, { msg: mcpErrMsg }, { locales })
  assert.match(errHtml, /tool-error/)
  assert.match(errHtml, /orch-error-banner/)
  assert.match(errHtml, /未找到会话/)
})

test('orchestrate_send modelInfo parsing, status/list model+effort chips, and list modelControl footer render across zh and en', async () => {
  const { loadLocales, loadSfc, renderComponent } = await import('./helpers/sfc-ssr.mjs')
  const orchestratorCardModule = await import(
    '../packages/agent/src/components/agentCommon/components/messages/tools/orchestratorCard.mjs'
  )
  const loaded = loadSfc(
    'packages/agent/src/components/agentCommon/components/messages/tools/ToolOrchestrator.vue',
    'tool-orchestrator-model-ssr',
    {
      './orchestratorCard.mjs': orchestratorCardModule,
      '../../../render.js': { renderContent, sliceMarkdownAtSafeBoundary },
      '../../../composables/useRichMarkdownEnhancer.js': { useRichMarkdownEnhancer: () => ({}) },
    },
  )
  const locales = loadLocales()

  // 1) send with result.applied (overrides raw args alias + carries clamping note)
  const appliedSendMsg = {
    role: 'tool',
    toolName: 'mcp__mindcraft-orchestrator__orchestrate_send',
    status: 'done',
    text: JSON.stringify({
      session: 'Worker-Fast',
      prompt: '快速体检',
      provider: 'claude',
      model: 'haiku',
      effort: 'max',
    }),
    toolResultContent: JSON.stringify({
      sent: true,
      provider: 'claude',
      applied: {
        model: 'claude-haiku-4-5',
        effort: 'medium',
        note: '档位 max 已自动夹紧至 medium',
      },
      target: { title: 'Worker-Fast', chatKeyTail: 'aa11bb22' },
    }),
  }
  const appliedCard = normalizeOrchestratorCard(appliedSendMsg)
  assert.deepEqual(appliedCard.modelInfo, {
    model: 'claude-haiku-4-5',
    shortModel: 'haiku-4-5',
    effort: 'medium',
    effortLabelKey: 'slashCmd.effortMedium',
    note: '档位 max 已自动夹紧至 medium',
    ignored: false,
    source: 'applied',
  })

  const appliedHeaderZh = await renderComponent(loaded.component, { msg: appliedSendMsg, part: 'header' }, { locales, lang: 'zh' })
  assert.match(appliedHeaderZh, /orch-model-pill/)
  assert.match(appliedHeaderZh, /orch-model-icon/)
  assert.match(appliedHeaderZh, /haiku-4-5/)
  assert.match(appliedHeaderZh, />中</)
  assert.match(appliedHeaderZh, /title="claude-haiku-4-5 · 中 — 档位 max 已自动夹紧至 medium"/)

  const appliedHeaderEn = await renderComponent(loaded.component, { msg: appliedSendMsg, part: 'header' }, { locales, lang: 'en' })
  assert.match(appliedHeaderEn, />Medium</)

  // 2) running send without result yet falls back to args.model / args.effort
  const runningSendCard = normalizeOrchestratorCard({
    role: 'tool',
    toolName: 'mcp__mindcraft-orchestrator__orchestrate_send',
    status: 'running',
    text: JSON.stringify({
      session: 'Worker-Agy',
      prompt: '检查性能',
      provider: 'antigravity',
      model: 'gemini-3.8-flash',
      effort: 'high',
    }),
  })
  assert.equal(runningSendCard.modelInfo.source, 'args')
  assert.equal(runningSendCard.modelInfo.ignored, false)
  assert.equal(runningSendCard.modelInfo.shortModel, 'gemini-3.8-flash')
  assert.equal(runningSendCard.modelInfo.effort, 'high')

  // 3) settings-disabled ignored case (result returned without applied + disabled note)
  const ignoredSendMsg = {
    role: 'tool',
    toolName: 'mcp__mindcraft-orchestrator__orchestrate_send',
    status: 'done',
    text: JSON.stringify({
      session: 'Worker-Muted',
      prompt: '继续',
      provider: 'claude',
      model: 'opus',
      effort: 'max',
    }),
    toolResultContent: JSON.stringify({
      sent: true,
      provider: 'claude',
      note: '设置中已关闭“允许编排指定模型与思考强度”，已忽略 model/effort 参数并沿用目标会话原配置',
      target: { title: 'Worker-Muted', chatKeyTail: 'cc33dd44' },
    }),
  }
  const ignoredCard = normalizeOrchestratorCard(ignoredSendMsg)
  assert.equal(ignoredCard.modelInfo.ignored, true)
  assert.equal(ignoredCard.modelInfo.model, 'opus')
  assert.match(ignoredCard.modelInfo.note, /已关闭/)
  const ignoredHeaderZh = await renderComponent(loaded.component, { msg: ignoredSendMsg, part: 'header' }, { locales, lang: 'zh' })
  assert.match(ignoredHeaderZh, /orch-model-pill is-ignored/)

  // 4) status single session & list_sessions with model+effort and modelControl catalog chips
  const statusMsg = {
    role: 'tool',
    toolName: 'mcp__mindcraft-orchestrator__orchestrate_status',
    status: 'done',
    text: JSON.stringify({ session: 'Worker-Fast', provider: 'antigravity' }),
    toolResultContent: JSON.stringify({
      provider: 'antigravity',
      sessions: [
        {
          title: 'Worker-Fast',
          chatKeyTail: 'aa11bb22',
          running: true,
          state: { model: 'gemini-3.8-flash', effort: 'medium' },
        },
      ],
    }),
  }
  const statusCard = normalizeOrchestratorCard(statusMsg)
  assert.equal(statusCard.singleSession.shortModel, 'gemini-3.8-flash')
  assert.equal(statusCard.singleSession.effort, 'medium')
  const statusHeaderZh = await renderComponent(loaded.component, { msg: statusMsg, part: 'header' }, { locales, lang: 'zh' })
  assert.match(statusHeaderZh, /gemini-3\.8-flash/)
  assert.match(statusHeaderZh, />中</)

  const listMsg = {
    role: 'tool',
    toolName: 'mcp__mindcraft-orchestrator__orchestrate_list_sessions',
    status: 'done',
    text: JSON.stringify({ provider: 'claude' }),
    toolResultContent: JSON.stringify({
      provider: 'claude',
      count: 1,
      sessions: [
        {
          title: 'ClaudeWorker',
          chatKeyTail: 'ee55ff66',
          running: false,
          model: 'claude-sonnet-4-6',
          effort: 'high',
        },
      ],
      modelControl: {
        defaultModel: 'claude-sonnet-4-6',
        models: [
          { id: 'claude-haiku-4-5', efforts: ['low', 'medium'] },
          { id: 'claude-sonnet-4-6', efforts: ['low', 'medium', 'high'] },
        ],
      },
    }),
  }
  const listCard = normalizeOrchestratorCard(listMsg)
  assert.equal(listCard.sessions[0].shortModel, 'sonnet-4-6')
  assert.equal(listCard.sessions[0].effort, 'high')
  assert.equal(listCard.modelControl.models.length, 2)
  assert.equal(listCard.modelControl.models[1].isDefault, true)

  const listDetailZh = await renderComponent(loaded.component, { msg: listMsg, part: 'detail' }, { locales, lang: 'zh' })
  assert.match(listDetailZh, /sonnet-4-6/)
  assert.match(listDetailZh, />高</)
  assert.match(listDetailZh, /orch-mc-footer/)
  assert.match(listDetailZh, /可编排模型/)
  assert.match(listDetailZh, /haiku-4-5/)
  assert.match(listDetailZh, /orch-mc-chip is-default/)
  assert.match(listDetailZh, /默认/)

  const listDetailEn = await renderComponent(loaded.component, { msg: listMsg, part: 'detail' }, { locales, lang: 'en' })
  assert.match(listDetailEn, /Available models/)
  assert.match(listDetailEn, /Default/)
})
